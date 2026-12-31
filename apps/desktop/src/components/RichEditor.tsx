import { forwardRef, type ComponentProps } from "react";
import { RichEditor as SharedRichEditor } from "@lumo/ui/rich-editor";
import { useOverlayScope } from "../lib/overlay-scope";
import { Avatar } from "./Avatar";
export type { RichEditorHandle } from "@lumo/ui/rich-editor";
import type { RichEditorHandle } from "@lumo/ui/rich-editor";

/** Bind the shared editor to the current desktop conversation and member avatars. */
export const RichEditor = forwardRef<RichEditorHandle, ComponentProps<typeof SharedRichEditor>>(
  (
    {
      renderMember = (member) => <Avatar avatar={member.avatar} name={member.name} size={22} />,
      ...props
    },
    ref,
  ) => {
    const scope = useOverlayScope();
    return <SharedRichEditor {...props} ref={ref} scope={scope} renderMember={renderMember} />;
  },
);
