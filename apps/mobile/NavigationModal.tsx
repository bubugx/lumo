import { Modal, type ModalProps } from "react-native";
import { useBrowserOverlayBack } from "./navigation";

export function NavigationModal({
  onRequestClose,
  browserBack = true,
  keepBrowserEntryOnBack = false,
  ...props
}: Omit<ModalProps, "onRequestClose"> & {
  onRequestClose: () => void;
  browserBack?: boolean;
  keepBrowserEntryOnBack?: boolean;
}) {
  useBrowserOverlayBack(
    browserBack && props.visible !== false,
    onRequestClose,
    keepBrowserEntryOnBack,
  );
  return <Modal {...props} onRequestClose={onRequestClose} />;
}
