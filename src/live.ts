import { useEffect, useState } from 'react';
import { onValue, ref, type Database, type QueryConstraint, query } from 'firebase/database';

const noConstraints: QueryConstraint[] = [];
export function useLive<T>(db: Database, path: string | null, constraints = noConstraints) {
  const [state, setState] = useState<{ path: string; value: T | null; error?: string }>();
  useEffect(() => {
    if (path === null) return;
    return onValue(query(ref(db, path), ...constraints), snapshot => {
      setState({ path, value: snapshot.val() as T | null });
    }, error => setState({ path, value: null, error: error.message }));
  }, [db, path, constraints]);
  return state?.path === path ? state : undefined;
}

export function useClock(offset: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return now + offset;
}
