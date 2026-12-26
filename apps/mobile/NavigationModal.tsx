import { Modal, type ModalProps } from "react-native";
import { useBrowserOverlayBack } from "./navigation";

export function NavigationModal({
  onRequestClose,
  browserBack = true,
  ...props
}: Omit<ModalProps, "onRequestClose"> & {
  onRequestClose: () => void;
  browserBack?: boolean;
}) {
  useBrowserOverlayBack(browserBack && props.visible !== false, onRequestClose);
  return <Modal {...props} onRequestClose={onRequestClose} />;
}
