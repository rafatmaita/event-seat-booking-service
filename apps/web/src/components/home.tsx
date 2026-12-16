'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/context';
import { loadUserName, saveUserName } from '../lib/user-name';
import { Board } from './board';
import { Fill } from './fill';
import { LanguageSwitch } from './language-switch';
import { NameForm } from './name-form';
import { PosterArt } from './poster-art';

export function Home() {
  const { t } = useI18n();
  // undefined: the saved name is not read yet. Local storage exists only in the browser, so this waits for mount.
  const [name, setName] = useState<string | null | undefined>(undefined);
  const [changing, setChanging] = useState(false);

  const changeButton = useRef<HTMLButtonElement>(null);
  const wasChanging = useRef(false);

  useEffect(() => setName(loadUserName(window.localStorage)), []);

  // The form leaves the page when it is closed; the keyboard goes back to the button that opened it.
  useEffect(() => {
    if (wasChanging.current && !changing) changeButton.current?.focus();
    wasChanging.current = changing;
  }, [changing]);

  const asking = name === null || changing;
  return (
    <div className={asking ? 'page page-welcome' : 'page'}>
      <div className="bar">
        {typeof name === 'string' && (
          <div className="who" hidden={changing}>
            <span className="who-name">
              <Fill text={t.bookingAs} slot="name">
                <bdi>{name}</bdi>
              </Fill>
            </span>
            <button
              ref={changeButton}
              type="button"
              className="quiet"
              onClick={() => setChanging(true)}
              title={t.nameChangeHint}
            >
              {t.nameChange}
            </button>
          </div>
        )}
        <LanguageSwitch />
      </div>
      {name === undefined && <main aria-busy="true" />}
      {asking && (
        <main className="welcome">
          <NameForm
            initialName={name ?? ''}
            onCancel={name === null ? undefined : () => setChanging(false)}
            onSubmit={(next) => {
              saveUserName(window.localStorage, next);
              setName(next);
              setChanging(false);
            }}
          />
          <PosterArt />
        </main>
      )}
      {typeof name === 'string' && (
        // Kept while the name form is open, so Cancel finds the selection as it was. A new name starts a new board.
        <main hidden={changing}>
          <Board key={name} name={name} />
        </main>
      )}
    </div>
  );
}
