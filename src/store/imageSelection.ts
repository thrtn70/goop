import { create } from "zustand";
import { subscribeWorkspaceRetirement } from "./workspaceDrafts";

// Session-only: older Goop versions refuse a whole draft save that holds a slot they do not know.
export const useImageSelection = create<{ path: string | null }>(() => ({ path: null }));
export function chooseImage(path: string | null) { useImageSelection.setState({ path }); }
export function forgetImageChoice(gone: readonly string[]) {
  useImageSelection.setState(state => state.path !== null && gone.includes(state.path) ? { path: null } : state);
}
subscribeWorkspaceRetirement(event => {
  if (!event.tool) chooseImage(null);
});
