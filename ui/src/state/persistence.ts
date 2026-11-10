/**
 * A small IndexedDB wrapper for the local conversation store (SPEC §11 gap 2).
 *
 * Only conversation metadata and message text are stored here. No token, API
 * key or design geometry is ever written.
 */

export interface StoredConversation {
  id: string;
}

const DATABASE_NAME = 'dawn-cad-studio';
const DATABASE_VERSION = 1;
const STORE_NAME = 'conversations';

export function indexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the local database failed'));
    request.onblocked = () => reject(new Error('the local database is blocked'));
  });
  return databasePromise;
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the local read failed'));
  });
}

function writeRequest<T>(request: IDBRequest<T>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('the local write failed'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, mode);
  const store = transaction.objectStore(STORE_NAME);
  const result = await action(store);
  if (mode === 'readwrite') {
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('the local write failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('the local write aborted'));
    });
  }
  return result;
}

/** Read every stored conversation. */
export async function readAllConversations<T extends StoredConversation>(): Promise<T[]> {
  return withStore('readonly', (store) => readRequest<T[]>(store.getAll() as IDBRequest<T[]>));
}

/** Insert or replace one conversation. */
export async function writeConversation<T extends StoredConversation>(value: T): Promise<void> {
  await withStore('readwrite', (store) => writeRequest(store.put(value)));
}

/** Delete one conversation by id. */
export async function deleteConversation(id: string): Promise<void> {
  await withStore('readwrite', (store) => writeRequest(store.delete(id)));
}

/** Delete every conversation (the Data & privacy clear action). */
export async function clearConversations(): Promise<void> {
  await withStore('readwrite', (store) => writeRequest(store.clear()));
}
