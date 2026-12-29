interface Props<T extends string> {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  /** Shares the available width equally instead of hugging the labels. */
  fill?: boolean;
}

/** Radio group drawn as one control; the browser provides the arrow keys. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  fill,
}: Props<T>) {
  return (
    <fieldset
      className={`min-w-0 rounded-lg bg-raised p-0.5 ${fill ? 'flex' : 'inline-flex'}`}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className={`relative flex h-8 cursor-pointer items-center justify-center rounded-md px-2.5 font-medium whitespace-nowrap text-ink-2 transition-colors hover:text-ink has-checked:bg-surface has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-accent ${fill ? 'flex-1' : ''}`}
        >
          <input
            type="radio"
            className="absolute inset-0 cursor-pointer opacity-0"
            name={label}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
