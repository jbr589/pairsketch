import { useEffect, useState } from 'react';
import { BoardList } from './BoardList';
import { BoardView } from './BoardView';
import { consumeTokenFragment } from './session';

const BOARD_ROUTE = /^#\/board\/([a-z0-9][a-z0-9-]{0,63})$/;

/** The board slug written in the URL fragment, or null for the list; a token fragment is consumed first. */
function readRoute(): string | null {
  if (consumeTokenFragment()) return null;
  const match = BOARD_ROUTE.exec(window.location.hash);
  return match === null ? null : match[1];
}

export function App() {
  const [slug, setSlug] = useState<string | null>(readRoute);
  useEffect(() => {
    const onChange = () => setSlug(readRoute());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return slug === null ? <BoardList /> : <BoardView key={slug} slug={slug} />;
}
