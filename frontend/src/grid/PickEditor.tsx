import type { ProvideEditorComponent, TextCell } from "@glideapps/glide-data-grid";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { earlyKeys } from "./earlyKeys";

export interface Option {
  value: string;
  label: string;
}

interface Config {
  useOptions(): readonly Option[];
  /** Called as people type, for lists too long to load at once */
  onSearch?(query: string): void;
}

/** A cell editor for choosing from a list. The cell shows a label, and picking sets its data to the option's value. */
export function pickEditor({ useOptions, onSearch }: Config): ProvideEditorComponent<TextCell> {
  return function PickEditor({ value, initialValue, onFinishedEditing }) {
    const options = useOptions();
    // Typing over a cell starts a search; opening it shows everything.
    const [query, setQuery] = useState(earlyKeys.text || (initialValue ?? ""));
    useEffect(() => {
      earlyKeys.text = "";
    }, []);
    const [active, setActive] = useState(-1);
    const listRef = useRef<HTMLUListElement>(null);

    useEffect(() => {
      if (!onSearch || !query) return;
      const timer = setTimeout(() => onSearch(query), 200);
      return () => clearTimeout(timer);
    }, [query]);

    const matches = options.filter(({ label }) => label.toLowerCase().includes(query.trim().toLowerCase()));
    const current = matches.findIndex((option) => option.label === value.data);
    const index = active >= 0 ? Math.min(active, matches.length - 1) : Math.max(current, 0);

    useEffect(() => {
      listRef.current?.children[index]?.scrollIntoView({ block: "nearest" });
    }, [index]);

    const choose = (option: Option | undefined, movement: readonly [0 | 1, 0 | 1]) =>
      onFinishedEditing(option && { ...value, data: option.value, displayData: option.label }, movement);

    function onKeyDown(event: KeyboardEvent) {
      const moves: Record<string, () => void> = {
        ArrowDown: () => setActive(Math.min(index + 1, matches.length - 1)),
        ArrowUp: () => setActive(Math.max(index - 1, 0)),
        Enter: () => choose(matches[index], [0, 1]),
        Tab: () => choose(matches[index], [1, 0]),
      };
      const move = moves[event.key];
      if (!move) return;
      event.preventDefault();
      event.stopPropagation();
      move();
    }

    return (
      <div className="picker" onKeyDown={onKeyDown}>
        <input
          autoFocus
          value={query}
          placeholder="Search"
          aria-label="Search options"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(-1);
          }}
        />
        <ul ref={listRef} role="listbox">
          {matches.map((option, i) => (
            <li
              key={option.value}
              role="option"
              aria-selected={i === index}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(option, [0, 0])}
            >
              {option.label}
            </li>
          ))}
          {!matches.length && <li className="muted">No matches</li>}
        </ul>
      </div>
    );
  };
}
