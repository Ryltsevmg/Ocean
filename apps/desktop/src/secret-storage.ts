/** Main-process system keyring operations shared by Desktop credential stores. */

/** Electron safeStorage operations used after application readiness. */
export interface DesktopSecretStorage {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend(): string
  encryptString(plaintext: string): Buffer
  decryptString(ciphertext: Buffer): string
}

/**
 * @param secrets - Electron safeStorage.
 * @param platform - Platform running the application.
 * @returns Whether encryption uses a supported operating-system key provider.
 */
export function hasProtectedStorage(secrets: DesktopSecretStorage, platform: NodeJS.Platform): boolean {
  return secrets.isEncryptionAvailable()
    && (platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(secrets.getSelectedStorageBackend()))
}
