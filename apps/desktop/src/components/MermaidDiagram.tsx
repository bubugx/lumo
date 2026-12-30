import {
  MermaidDiagram as SharedDiagram,
  MermaidPreview,
  type MermaidPreviewProps,
} from "@lumo/ui/mermaid";
import { useScopeDismiss } from "../lib/overlay-scope";

function ScopedPreview(props: MermaidPreviewProps) {
  useScopeDismiss(props.onClose);
  return <MermaidPreview {...props} />;
}

export function MermaidDiagram({ source }: { source: string }) {
  return <SharedDiagram source={source} Preview={ScopedPreview} />;
}
