import { createContext, useContext } from "react";
import type { MessageArtifact } from "./message-artifacts";
import type { Attachment, Message, SendOptions, Session, ToolBlock } from "./types";

/** A conversation keeps the desktop UI; only its data and commands change owner. */
export interface ConversationSource {
  deviceId: string;
  session: Session;
  online: boolean;
  failed: ReadonlySet<string>;
  artifacts: ReadonlyMap<string, MessageArtifact[]>;
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  readBlock: (messageId: string, block: ToolBlock) => Promise<ToolBlock>;
  readUserMessage: (messageId: string) => Promise<string>;
  readChanges: (
    messageId: string,
    offset: number,
  ) => Promise<{
    changes: NonNullable<Message["fileChanges"]>;
    nextOffset: number | null;
    total: number;
  }>;
  readImage: (
    messageId: string,
    reference: string,
    attachment: boolean,
  ) => Promise<{ data: string; mime: string }>;
  send: (text: string, attachments?: Attachment[], options?: SendOptions) => Promise<void>;
  fork: (fromMessageId: string, toMessageId: string) => Promise<void>;
  remove: (messageId: string) => Promise<void>;
  approve: (message: Message, allow: boolean, answer?: string) => Promise<void>;
}

export const ConversationSourceScope = createContext<ConversationSource | undefined>(undefined);
export const useConversationSource = () => useContext(ConversationSourceScope);
