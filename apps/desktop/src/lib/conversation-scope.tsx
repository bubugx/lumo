import { createContext } from "react";

/** Links in shared conversation renderers must retain their owning session. */
export const ConversationSessionScope = createContext<string | undefined>(undefined);
