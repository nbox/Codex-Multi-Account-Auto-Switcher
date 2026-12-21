import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAppLocalization } from "../localization.js";

export function FindInPageBar({ onClose }: { readonly onClose: () => void }) {
  const { t } = useAppLocalization();
  const inputRef = useRef<HTMLInputElement>(null);
  const requestIdRef = useRef(-1);
  const directionRef = useRef(true);
  const caretPositionRef = useRef<number | null>(null);
  const queryRef = useRef("");
  const [query, setQuery] = useState("");
  const [activeMatchOrdinal, setActiveMatchOrdinal] = useState(0);
  const [matches, setMatches] = useState(0);

  const restoreInputFocus = useCallback(() => {
    const input = inputRef.current;
    if (input === null) return;
    input.focus({ preventScroll: true });
    const caret = caretPositionRef.current;
    if (caret !== null) input.setSelectionRange(caret, caret);
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      void window.codexSwitcher.stopFindInPage();
    };
  }, []);

  useEffect(() => {
    return window.codexSwitcher.onFindInPageResult((result) => {
      if (result.requestId !== requestIdRef.current) return;
      const currentQuery = queryRef.current;
      const selfMatchCount = currentQuery.length > 0 ? 1 : 0;
      const pageMatches = Math.max(0, result.matches - selfMatchCount);
      const activeIsSearchInput =
        selfMatchCount > 0 && result.matches > 0 && result.activeMatchOrdinal === result.matches;

      if (activeIsSearchInput && pageMatches > 0) {
        void window.codexSwitcher
          .findInPage(currentQuery, directionRef.current, true)
          .then((response) => {
            requestIdRef.current = response.requestId;
            restoreInputFocus();
          });
        return;
      }
      if (activeIsSearchInput && pageMatches === 0) {
        void window.codexSwitcher.stopFindInPage();
      }
      setActiveMatchOrdinal(activeIsSearchInput ? 0 : result.activeMatchOrdinal);
      setMatches(pageMatches);
      restoreInputFocus();
    });
  }, [restoreInputFocus]);

  useLayoutEffect(() => {
    restoreInputFocus();
  }, [query, restoreInputFocus]);

  const find = async (text: string, forward: boolean, findNext: boolean) => {
    directionRef.current = forward;
    if (text.length === 0) {
      requestIdRef.current = -1;
      setActiveMatchOrdinal(0);
      setMatches(0);
      await window.codexSwitcher.stopFindInPage();
      return;
    }
    const response = await window.codexSwitcher.findInPage(text, forward, findNext);
    requestIdRef.current = response.requestId;
    restoreInputFocus();
  };

  const close = () => {
    void window.codexSwitcher.stopFindInPage();
    onClose();
  };

  const step = (forward: boolean) => {
    if (query.length > 0) void find(query, forward, false);
  };

  return (
    <div aria-label={t("renderer:find.label")} className="find-in-page" role="search">
      <input
        aria-label={t("renderer:find.placeholder")}
        autoComplete="off"
        className="find-in-page__input"
        maxLength={512}
        onSelect={(event) => {
          caretPositionRef.current = event.currentTarget.selectionStart ?? caretPositionRef.current;
        }}
        onChange={(event) => {
          const value = event.target.value;
          queryRef.current = value;
          caretPositionRef.current = event.target.selectionStart ?? value.length;
          setQuery(value);
          void find(value, true, true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (event.key === "Enter") {
            event.preventDefault();
            step(!event.shiftKey);
          }
        }}
        placeholder={t("renderer:find.placeholder")}
        ref={inputRef}
        type="search"
        value={query}
      />
      <span aria-live="polite" className="find-in-page__count">
        {matches > 0
          ? t("renderer:find.matchCount", {
              active: activeMatchOrdinal,
              total: matches,
            })
          : query.length > 0
            ? t("renderer:find.noMatches")
            : null}
      </span>
      <button
        aria-label={t("renderer:find.previous")}
        className="find-in-page__button"
        disabled={matches === 0}
        onClick={() => step(false)}
        type="button"
      >
        ‹
      </button>
      <button
        aria-label={t("renderer:find.next")}
        className="find-in-page__button"
        disabled={matches === 0}
        onClick={() => step(true)}
        type="button"
      >
        ›
      </button>
      <button
        aria-label={t("renderer:find.close")}
        className="find-in-page__button"
        onClick={close}
        type="button"
      >
        ×
      </button>
    </div>
  );
}
