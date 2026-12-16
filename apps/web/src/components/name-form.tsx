'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';
import { AlertIcon } from './icons';

const MAX_NAME_CHARACTERS = 50; // characters, not UTF-16 units: 50 emoji are valid (SPEC section 6)

interface Props {
  initialName: string;
  /** Present when a name is already set, so the form can be dismissed. */
  onCancel?: () => void;
  onSubmit: (name: string) => void;
}

export function NameForm({ initialName, onCancel, onSubmit }: Props) {
  const { t } = useI18n();
  const inputId = useId();
  const errorId = useId();
  const [value, setValue] = useState(initialName);
  const [invalid, setInvalid] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  /** Counts refused submits, so that a second one moves the focus again although `invalid` has not changed. */
  const [refusals, setRefusals] = useState(0);

  // After the render that shows the message, so the field's description already holds it when the focus lands there.
  useEffect(() => {
    if (refusals > 0) field.current?.focus();
  }, [refusals]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const name = value.trim();
    if (name === '' || [...name].length > MAX_NAME_CHARACTERS) {
      setInvalid(true);
      setRefusals((count) => count + 1);
      return;
    }
    onSubmit(name);
  }

  return (
    <form className="name-form" onSubmit={submit} noValidate>
      <h1 className="name-heading">{t.nameHeading}</h1>
      <p>{t.nameIntro}</p>
      <label htmlFor={inputId}>{t.nameLabel}</label>
      <input
        ref={field}
        id={inputId}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setInvalid(false);
        }}
        autoComplete="name"
        autoFocus
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
      />
      {invalid && (
        <p id={errorId} className="field-error">
          <AlertIcon />
          {t.nameInvalid}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary">
          {t.nameContinue}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            {t.nameCancel}
          </button>
        )}
      </div>
    </form>
  );
}
