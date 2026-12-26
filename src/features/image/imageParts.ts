import type { ComponentType } from "react";

export interface ImagePartProps {
  /** The chosen image. */
  file: string;
  /** Every image in the list, for the operation that acts on all of them. */
  files: string[];
  /** The same list as it was saved. An older version could save an image twice, and a setting for the whole list is stored under it. */
  savedFiles: string[];
}

export interface ImageActionProps extends ImagePartProps {
  onDone: () => void;
}

/** One operation, split so the page can place each part in the shared workspace. */
export interface ImageOperationParts {
  /** Edits made on the picture itself, shown above the list. */
  Canvas?: ComponentType<ImagePartProps>;
  Settings: ComponentType<ImagePartProps>;
  Action: ComponentType<ImageActionProps>;
  Summary: ComponentType<ImagePartProps>;
}

/** Settings of a one-image operation belong to that image. */
export const chosenImageScope = ({ file }: ImagePartProps) => ["source", file];
