'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/context';
import { loadUserName, saveUserName } from '../lib/user-name';
import { Board } from './board';
import { NameForm } from './name-form';

export function Home() {
  const { t, tf } = useI18n();
  // undefined: the saved name is not read yet. Local storage exists only in the browser, so this waits for mount.
  const [name, setName] = useState<string | null | undefined>(undefined);
  const [changing, setChanging] = useState(false);

  useEffect(() => setName(loadUserName(window.localStorage)), []);

  if (name === undefined) return <main className="shell" aria-busy="true" />;

  if (name === null || changing) {
    return (
      <main className="shell shell-narrow">
        <NameForm
          initialName={name ?? ''}
          onCancel={name === null ? undefined : () => setChanging(false)}
          onSubmit={(next) => {
            saveUserName(window.localStorage, next);
            setName(next);
            setChanging(false);
          }}
        />
      </main>
    );
  }

  return (
    <main className="shell">
      <div className="who">
        <span>{tf('bookingAs', { name })}</span>
        <button type="button" onClick={() => setChanging(true)} title={t.nameChangeHint}>
          {t.nameChange}
        </button>
      </div>
      <Board key={name} name={name} />
    </main>
  );
}
