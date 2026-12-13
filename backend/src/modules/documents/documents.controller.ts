import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Response } from 'express';
import { DocumentsService, UploadedFile as Upload } from './documents.service';
import { AuthUser, CurrentUser } from '../../common/decorators';
import { config } from '../../config/configuration';

// Memory storage: plaintext never touches disk; the hard cap bounds memory use.
const upload = () => FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: config.storage.maxUploadBytes, files: 1 } });
const FILE_BODY = { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, category: { type: 'string' } } } };

export function sendDocument(res: Response, doc: { buffer: Buffer; fileName: string; mimeType: string; sha256: string }) {
  const ascii = doc.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.set({
    'Content-Type': doc.mimeType,
    'Content-Length': String(doc.buffer.length),
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
    'X-Document-SHA256': doc.sha256,
    'Access-Control-Expose-Headers': 'Content-Disposition, X-Document-SHA256',
  });
  res.send(doc.buffer);
}

@ApiTags('Document Vault')
@ApiBearerAuth()
@Controller('api/v1')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Post('versions/:versionId/documents')
  @HttpCode(202)
  @UseInterceptors(upload())
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @ApiOperation({ summary: 'Attach a document (default: the legal will package) to a draft version. 202: scanning continues asynchronously.' })
  uploadToVersion(@CurrentUser('id') userId: string, @Param('versionId') versionId: string, @UploadedFile() file: Upload, @Body('category') category?: string) {
    return this.documents.upload(userId, file, { versionId, category });
  }

  @Post('estates/:estateId/documents')
  @HttpCode(202)
  @UseInterceptors(upload())
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @ApiOperation({ summary: 'Upload a document to the estate vault' })
  uploadToEstate(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @UploadedFile() file: Upload, @Body('category') category?: string) {
    return this.documents.upload(userId, file, { estateId, category });
  }

  @Post('assets/:assetId/documents')
  @HttpCode(202)
  @UseInterceptors(upload())
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @ApiOperation({ summary: 'Upload ownership evidence for an asset' })
  uploadToAsset(@CurrentUser('id') userId: string, @Param('assetId') assetId: string, @UploadedFile() file: Upload) {
    return this.documents.upload(userId, file, { assetId, category: 'ASSET_EVIDENCE' });
  }

  @Post('activation-cases/:caseId/evidence')
  @HttpCode(202)
  @UseInterceptors(upload())
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @ApiOperation({ summary: 'Upload evidence for an activation case' })
  uploadEvidence(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @UploadedFile() file: Upload) {
    return this.documents.upload(userId, file, { activationCaseId: caseId, category: 'ACTIVATION_EVIDENCE' });
  }

  @Get('estates/:estateId/documents')
  @ApiOperation({ summary: 'Documents the caller may see in an estate (cursor paginated)' })
  list(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('category') category?: string) {
    return this.documents.list(userId, estateId, { limit: limit ? Number(limit) : undefined, cursor, category });
  }

  @Get('documents/:documentId')
  @ApiOperation({ summary: 'Document metadata (never storage paths or key material)' })
  get(@CurrentUser('id') userId: string, @Param('documentId') documentId: string) {
    return this.documents.get(userId, documentId);
  }

  @Get('documents/:documentId/download')
  @ApiHeader({ name: 'x-step-up-token', required: false, description: 'Required for sensitive documents' })
  @ApiOperation({ summary: 'Controlled download: authorised, integrity-checked, audited. Sensitive documents require step-up.' })
  async download(@CurrentUser() user: AuthUser, @Param('documentId') documentId: string, @Res() res: Response) {
    sendDocument(res, await this.documents.download(user, documentId));
  }

  @Post('documents/:documentId/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Recompute the stored object\'s SHA-256 and compare with the recorded hash' })
  verify(@CurrentUser('id') userId: string, @Param('documentId') documentId: string) {
    return this.documents.verifyIntegrity(userId, documentId);
  }

  @Delete('documents/:documentId')
  @ApiOperation({ summary: 'Archive a document (testator). Not allowed for documents of a finalized version.' })
  archive(@CurrentUser('id') userId: string, @Param('documentId') documentId: string) {
    return this.documents.archive(userId, documentId);
  }
}
