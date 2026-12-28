import { type ProvideEditorComponent, type TextCell, TextCellEntry } from "@glideapps/glide-data-grid";
import { useLayoutEffect, useRef } from "react";
import { earlyKeys } from "./earlyKeys";

/**
 * The grid's own text editor can lose an edit when Enter follows the last
 * letter very quickly, so this one saves exactly what's in the box.
 */
export const TextEditor: ProvideEditorComponent<TextCell> = ({ value, onChange, onFinishedEditing, isHighlighted, validatedSelection }) => {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { text } = earlyKeys;
    earlyKeys.text = "";
    if (text.length > 1) onChange({ ...value, data: text });
  }, []);
  return (
    <div
      ref={box}
      onKeyDown={(event) => {
        const enter = event.key === "Enter" && !event.shiftKey;
        if ((!enter && event.key !== "Tab") || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        const data = box.current!.querySelector("textarea")!.value;
        onFinishedEditing({ ...value, data }, enter ? [0, 1] : [event.shiftKey ? -1 : 1, 0]);
      }}
    >
      <TextCellEntry
        autoFocus
        highlight={isHighlighted}
        validatedSelection={validatedSelection}
        value={value.data}
        altNewline
        onChange={(event) => onChange({ ...value, data: event.target.value })}
      />
    </div>
  );
};
