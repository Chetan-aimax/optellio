/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GOOGLE_SHEETS_WEBHOOK_URL?: string;
  readonly VITE_GOOGLE_SHEETS_WEBHOOK_TOKEN?: string;
  readonly VITE_GOOGLE_SHEETS_TAB_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
