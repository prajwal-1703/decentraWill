import { Injectable, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../../config/configuration';

/**
 * Object storage boundary. Only ciphertext is ever handed to it. Domain code
 * depends on this interface, never on the AWS SDK or the filesystem.
 */
export interface StorageProvider {
  readonly name: string;
  init(): Promise<void>;
  putObject(key: string, data: Buffer): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  healthy(): Promise<boolean>;
}

const SAFE_KEY = /^[A-Za-z0-9_-]{8,128}$/;
const assertKey = (key: string) => {
  if (!SAFE_KEY.test(key)) throw new Error('Invalid object key');
};

/** Encrypted files on local disk: development and single-node home servers. */
export class LocalStorageProvider implements StorageProvider {
  readonly name = 'local';
  constructor(private readonly dir: string) {}

  async init() {
    await fs.promises.mkdir(this.dir, { recursive: true });
  }
  async putObject(key: string, data: Buffer) {
    assertKey(key);
    await fs.promises.writeFile(path.join(this.dir, key), data, { mode: 0o600 });
  }
  async getObject(key: string) {
    assertKey(key);
    return fs.promises.readFile(path.join(this.dir, key));
  }
  async deleteObject(key: string) {
    assertKey(key);
    await fs.promises.rm(path.join(this.dir, key), { force: true });
  }
  async healthy() {
    try {
      await fs.promises.access(this.dir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
}

/** S3-compatible storage: MinIO locally / on a home server, AWS S3 later. */
export class S3StorageProvider implements StorageProvider {
  readonly name = 's3';
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(cfg: typeof config.storage.s3) {
    this.bucket = cfg.bucket;
    this.client = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      forcePathStyle: cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
    });
  }

  async init() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
  }
  async putObject(key: string, data: Buffer) {
    assertKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: 'application/octet-stream' }));
  }
  async getObject(key: string) {
    assertKey(key);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }
  async deleteObject(key: string) {
    assertKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async healthy() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }
}

@Injectable()
export class StorageService implements OnModuleInit {
  readonly provider: StorageProvider = config.storage.provider === 's3' ? new S3StorageProvider(config.storage.s3) : new LocalStorageProvider(config.storage.localDir);

  onModuleInit() {
    return this.provider.init();
  }
  putObject(key: string, data: Buffer) {
    return this.provider.putObject(key, data);
  }
  getObject(key: string) {
    return this.provider.getObject(key);
  }
  deleteObject(key: string) {
    return this.provider.deleteObject(key);
  }
  healthy() {
    return this.provider.healthy();
  }
}

/**
 * Optional public-network mirror of the ENCRYPTED bytes (backend spec §4/§5):
 * never the primary vault, never plaintext, and the wrapped DEK stays in
 * PostgreSQL, so a CID alone reveals nothing.
 */
export interface IpfsProvider {
  readonly name: string;
  /** Adds and pins the bytes; returns the content identifier (CID). */
  add(data: Buffer): Promise<string>;
}

/** Any Kubo-compatible HTTP API (local node, Pinata/Infura-style gateways). */
export class KuboIpfsProvider implements IpfsProvider {
  readonly name = 'kubo';
  constructor(private readonly apiUrl: string) {}

  async add(data: Buffer): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(data)]), 'artifact.bin');
    const res = await fetch(`${this.apiUrl.replace(/\/$/, '')}/api/v0/add?pin=true&cid-version=1`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`IPFS add failed: HTTP ${res.status}`);
    const body = (await res.json()) as { Hash?: string };
    if (!body.Hash) throw new Error('IPFS add returned no CID');
    return body.Hash;
  }
}

export const ipfsProvider = (): IpfsProvider | null => (config.ipfs.provider === 'kubo' ? new KuboIpfsProvider(config.ipfs.apiUrl) : null);
