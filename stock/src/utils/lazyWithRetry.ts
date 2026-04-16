type Importer<T> = () => Promise<T>;

const RETRY_PREFIX = 'lazy-retry:';

function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk \d+ failed/i.test(message);
}

function buildRetryKey(key: string): string {
  return `${RETRY_PREFIX}${key}`;
}

export async function lazyWithRetry<T>(importer: Importer<T>, key: string): Promise<T> {
  try {
    const mod = await importer();
    sessionStorage.removeItem(buildRetryKey(key));
    return mod;
  } catch (error) {
    if (typeof window !== 'undefined' && isChunkLoadError(error)) {
      const retryKey = buildRetryKey(key);
      const alreadyRetried = sessionStorage.getItem(retryKey) === '1';

      if (!alreadyRetried) {
        sessionStorage.setItem(retryKey, '1');
        window.location.reload();
        return new Promise<T>(() => {});
      }
    }

    throw error;
  }
}
