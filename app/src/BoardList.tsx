import { useEffect, useState, type FormEvent } from 'react';
import { createBoard, HttpError, listBoards, rejectToken, type AuthState, type BoardEntry } from './session';

const SLUG_PATTERN = '[a-z0-9][a-z0-9\\-]{0,63}';

function describeFailure(error: unknown): string {
  if (error instanceof HttpError && error.status === 401) {
    return 'Access denied. Open the address printed by "pairsketch serve": it carries the access token.';
  }
  if (error instanceof HttpError && error.status === 409) return 'A board with this slug already exists.';
  if (error instanceof HttpError && error.status === 400) return 'The slug or the title is not valid.';
  return 'The server did not answer.';
}

export function BoardList() {
  const [boards, setBoards] = useState<BoardEntry[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [auth, setAuth] = useState<AuthState | undefined>(undefined);

  useEffect(() => {
    let current = true;
    listBoards().then(
      (entries) => {
        if (!current) return;
        setBoards(entries);
        setAuth('ok');
      },
      (error: unknown) => {
        if (!current) return;
        setFailure(describeFailure(error));
        if (error instanceof HttpError && error.status === 401) setAuth(rejectToken());
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setCreating(true);
    setFailure(null);
    try {
      const created = await createBoard(slug, title);
      window.location.hash = `#/board/${created.slug}`;
    } catch (error) {
      setFailure(describeFailure(error));
    } finally {
      setCreating(false);
    }
  }

  return (
    <main id="pairsketch-root" className="list" data-auth={auth}>
      <h1>pairsketch</h1>
      {failure !== null && <p role="alert" className="problem">{failure}</p>}
      {boards !== null && boards.length === 0 && <p className="muted">No board yet. Create the first one below.</p>}
      {boards !== null && boards.length > 0 && (
        <ul className="boards">
          {boards.map((board) => (
            <li key={board.slug}>
              <a href={`#/board/${board.slug}`}>
                <span className="board-title">{board.title}</span>
                <span className="board-slug">{board.slug}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {boards !== null && (
        <form onSubmit={onCreate} className="create">
          <h2>New board</h2>
          <label>
            Slug
            <input
              type="text"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              pattern={SLUG_PATTERN}
              required
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label>
            Title
            <input type="text" value={title} onChange={(event) => setTitle(event.target.value)} autoComplete="off" />
          </label>
          <button type="submit" disabled={creating}>
            Create
          </button>
        </form>
      )}
    </main>
  );
}
