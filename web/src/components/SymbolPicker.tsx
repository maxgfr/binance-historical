import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { normalizePair } from '@core/config';
import { searchSymbols } from '../data/symbols';
import type { SymbolInfo } from '../data/symbols';
import { formatChange, trimZeros } from '../lib/number';
import { toDay } from '../lib/time';
import type { Loadable } from './hooks';
import { Icon } from './Icon';

const MAX_RESULTS = 100;

interface Props {
  symbols: Loadable<SymbolInfo[]>;
  onPick: (symbol: string) => void;
  /** Accessible name of the button. */
  label: string;
  className: string;
  children: ReactNode;
  /** Opens with "/" from anywhere on the page. */
  shortcut?: boolean;
}

export function SymbolPicker({
  symbols,
  onPick,
  label,
  className,
  children,
  shortcut,
}: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!shortcut) return;
    const listener = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.key !== '/' ||
        event.metaKey ||
        event.ctrlKey ||
        target.closest('input:not([type=radio]), select, textarea')
      )
        return;
      event.preventDefault();
      popover.current?.showPopover();
    };
    addEventListener('keydown', listener);
    return () => removeEventListener('keydown', listener);
  }, [shortcut]);

  /** The popover lives in the top layer: it is placed by hand next to its button. */
  const place = () => {
    const box = popover.current!;
    const anchor = button.current!.getBoundingClientRect();
    const width = Math.min(400, innerWidth - 16);
    const below = innerHeight - anchor.bottom - 12;
    const above = anchor.top - 12;
    const upwards = below < 280 && above > below;
    Object.assign(box.style, {
      width: `${width}px`,
      left: `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`,
      maxHeight: `${Math.min(480, upwards ? above : below)}px`,
      top: upwards ? 'auto' : `${anchor.bottom + 4}px`,
      bottom: upwards ? `${innerHeight - anchor.top + 4}px` : 'auto',
    });
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={className}
      >
        {children}
      </button>
      <div
        ref={popover}
        id={id}
        popover="auto"
        className="fixed inset-auto m-0 flex-col overflow-hidden rounded-xl bg-surface text-ink shadow-[0_8px_30px_-6px_rgb(0_0_0/0.35)] open:flex dark:shadow-black"
        onBeforeToggle={(event) => {
          if (event.newState === 'open') place();
        }}
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        {open && (
          <Results
            symbols={symbols}
            onPick={(symbol) => {
              popover.current?.hidePopover();
              onPick(symbol);
            }}
          />
        )}
      </div>
    </>
  );
}

function Results({
  symbols,
  onPick,
}: {
  symbols: Loadable<SymbolInfo[]>;
  onPick: (symbol: string) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const found = searchSymbols(symbols.data ?? [], query);
  const options = found.slice(0, MAX_RESULTS);
  // Binance drops old futures contracts from its list but keeps their candles.
  let typed: string | undefined;
  try {
    typed = normalizePair(query);
  } catch {
    // Not a symbol yet.
  }
  const custom =
    typed &&
    // While the list loads, Enter must not pick half a name.
    (symbols.data || symbols.error) &&
    !found.some((info) => info.symbol === typed)
      ? typed
      : undefined;
  const count = options.length + (custom ? 1 : 0);
  const pick = (index: number) => {
    const symbol = options[index]?.symbol ?? custom;
    if (symbol) onPick(symbol);
  };
  const optionId = (index: number) => `${id}-${index}`;
  const highlight = (index: number) => {
    setActive(index);
    document
      .getElementById(optionId(index))
      ?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 text-ink-3">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search symbols"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={count ? optionId(active) : undefined}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="BTC, ETHUSDT…"
          className="h-11 w-full bg-transparent text-ink outline-none placeholder:text-ink-3"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (step && count) {
              event.preventDefault();
              highlight((active + step + count) % count);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              pick(active);
            }
          }}
        />
      </div>
      {symbols.error && (
        <div className="shrink-0 space-y-2 p-3 text-ink-2">
          <p>The symbol list did not load. {symbols.error}</p>
          <button
            type="button"
            className="button button-outline"
            onClick={symbols.retry}
          >
            Load symbols again
          </button>
        </div>
      )}
      {!symbols.data && !symbols.error && (
        <div
          className="space-y-3 p-3"
          role="status"
          aria-label="Loading symbols"
        >
          {[70, 55, 80, 60, 45].map((width) => (
            <div
              key={width}
              className="skeleton h-4"
              style={{ width: `${width}%` }}
            />
          ))}
        </div>
      )}
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label="Symbols"
        className="overflow-y-auto overscroll-contain p-1"
      >
        {options.map((info, index) => (
          <li
            key={info.symbol}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 aria-selected:bg-raised"
            onPointerMove={() => setActive(index)}
            onClick={() => pick(index)}
          >
            <span className="truncate font-medium">{info.symbol}</span>
            {!info.active && (
              <span className="rounded bg-raised px-1.5 text-xs text-ink-2">
                Not trading
              </span>
            )}
            {info.delivery !== undefined && (
              <span className="truncate text-xs text-ink-3">
                Expires {toDay(info.delivery)}
              </span>
            )}
            <span className="ml-auto pl-2 whitespace-nowrap text-ink-2">
              {info.last && trimZeros(info.last)}
            </span>
            {info.change !== undefined && (
              <span
                className={`w-16 shrink-0 text-right ${info.change < 0 ? 'text-down-ink' : 'text-up-ink'}`}
              >
                {formatChange(info.change)}
              </span>
            )}
          </li>
        ))}
        {custom && (
          <li
            id={optionId(options.length)}
            role="option"
            aria-selected={active === options.length}
            className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 aria-selected:bg-raised"
            onPointerMove={() => setActive(options.length)}
            onClick={() => pick(options.length)}
          >
            Try <span className="font-medium">{custom}</span>
            <span className="truncate text-xs text-ink-3">
              not in Binance’s current list
            </span>
          </li>
        )}
      </ul>
      {found.length > MAX_RESULTS && (
        <p className="shrink-0 border-t border-line px-3 py-2 text-xs text-ink-3">
          First {MAX_RESULTS} of {found.length}, by 24 h volume. Type to narrow
          down.
        </p>
      )}
    </>
  );
}
