import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  Platform,
  type LayoutChangeEvent,
  type TextInput,
  type TextInputProps,
  type TextStyle,
} from "react-native";

export function useMultilineInput(
  value: string | undefined,
  multiline: boolean,
  minHeight: number,
  maxHeight: number,
  inputRef?: RefObject<TextInput | null>,
) {
  const internalRef = useRef<TextInput>(null);
  const ref = inputRef ?? internalRef;
  const [width, setWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const web = Platform.OS === "web";

  useLayoutEffect(() => {
    if (!web || !multiline || !value) return;
    const input = ref.current as unknown as HTMLTextAreaElement | null;
    if (!input) return;
    const { height, minHeight } = input.style;
    const scrollTop = input.scrollTop;
    input.style.minHeight = "0";
    input.style.height = "0";
    const measured = input.scrollHeight + input.offsetHeight - input.clientHeight;
    input.style.height = height;
    input.style.minHeight = minHeight;
    input.scrollTop = scrollTop;
    setContentHeight(measured);
  }, [value, width, multiline, web]);

  const height =
    multiline && value ? Math.max(minHeight, Math.min(maxHeight, contentHeight)) : minHeight;
  const scrollEnabled = !!multiline && !!value && contentHeight > maxHeight;
  return {
    ref,
    onLayout:
      web && multiline
        ? (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)
        : undefined,
    onContentSizeChange:
      !web && multiline
        ? (((event) =>
            setContentHeight(
              Math.ceil(event.nativeEvent.contentSize.height),
            )) satisfies NonNullable<TextInputProps["onContentSizeChange"]>)
        : undefined,
    scrollEnabled: multiline ? scrollEnabled : undefined,
    style: {
      height,
      ...(web && multiline && { overflowY: scrollEnabled ? "auto" : "hidden", resize: "none" }),
    } as TextStyle,
  };
}
