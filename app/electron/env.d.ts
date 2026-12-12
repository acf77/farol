interface ImportMetaEnv {
  /** Public GitHub App client ID for GitHub's desktop device flow. */
  readonly MAIN_VITE_GITHUB_CLIENT_ID?: string
  readonly MAIN_VITE_GITHUB_APP_SLUG?: string
  /** Build-time override for the built-in remote service address (`electron/service-url.ts`). */
  readonly MAIN_VITE_FAROL_SERVICE_URL?: string
}
