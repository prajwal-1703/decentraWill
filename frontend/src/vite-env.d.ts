/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Origin of the API, e.g. https://api.example.org. Empty = same origin (dev proxy / reverse proxy). */
  readonly VITE_API_BASE_URL?: string;
}
