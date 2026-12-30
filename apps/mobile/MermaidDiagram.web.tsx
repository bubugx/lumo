import {
  MermaidDiagram as SharedDiagram,
  MermaidPreview,
  type MermaidPreviewProps,
} from "@lumo/ui/mermaid";
import { useBrowserOverlayBack } from "./navigation";

function BrowserPreview(props: MermaidPreviewProps) {
  useBrowserOverlayBack(true, props.onClose);
  return <MermaidPreview {...props} />;
}

export function MermaidDiagram({ source }: { source: string }) {
  return <SharedDiagram source={source} Preview={BrowserPreview} />;
}
