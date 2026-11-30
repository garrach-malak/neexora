/// <reference types="vite/client" />

declare global {
  interface Window {
    __NEXORA_STANDALONE__?: boolean;
  }
}

export {};
