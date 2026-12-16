import { createContext } from "react";
import { viewerObjectUrl } from "./viewer-object-url";

/** A picture of a message as fetched: its address once it came, or that it could not be. */
export interface MessagePicture {
  url?: string;
  failed: boolean;
}

/**
 * The pictures one sent message fetched, by file id, so its thumbnails and its viewer show a
 * picture from one fetch. It lives as long as the message's attachments and their client and
 * conversation: `clear` revokes every address and drops what is still on the way.
 */
export interface MessagePictures {
  read(fileId: string): MessagePicture | undefined;
  load(fileId: string): void;
  subscribe(listener: () => void): () => void;
  clear(): void;
}

export const MessagePicturesContext = createContext<MessagePictures | undefined>(undefined);

export function createMessagePictures(
  fetchContent: (fileId: string) => Promise<Blob>
): MessagePictures {
  let pictures = new Map<string, MessagePicture>();
  const listeners = new Set<() => void>();
  let generation = 0;

  function settle(fileId: string, picture: MessagePicture) {
    pictures.set(fileId, picture);
    listeners.forEach((listener) => listener());
  }

  return {
    read: (fileId) => pictures.get(fileId),
    load(fileId) {
      if (pictures.has(fileId)) {
        return;
      }
      const started = generation;
      pictures.set(fileId, { failed: false });
      void fetchContent(fileId)
        .then((blob) => viewerObjectUrl(blob, "image"))
        .then(
          (url) => {
            if (started === generation) {
              settle(fileId, { url, failed: false });
            } else {
              URL.revokeObjectURL(url);
            }
          },
          () => {
            if (started === generation) {
              settle(fileId, { failed: true });
            }
          }
        );
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear() {
      generation += 1;
      for (const picture of pictures.values()) {
        if (picture.url) {
          URL.revokeObjectURL(picture.url);
        }
      }
      pictures = new Map();
      listeners.forEach((listener) => listener());
    }
  };
}
