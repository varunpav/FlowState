import { load } from "@tauri-apps/plugin-store";
import { normalizeTodos, type Todo } from "./core/todos";

// Its own file, so a bad entry here can never touch settings or the water log.
const STORE_PATH = "todos.json";
const TODOS_KEY = "todos";

async function getStore() {
  return load(STORE_PATH, { autoSave: false });
}

export async function loadTodos(): Promise<Todo[]> {
  const store = await getStore();
  return normalizeTodos(await store.get(TODOS_KEY));
}

export async function saveTodos(todos: readonly Todo[]): Promise<void> {
  const store = await getStore();
  await store.set(TODOS_KEY, todos);
  await store.save();
}
