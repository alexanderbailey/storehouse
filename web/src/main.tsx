import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow/latin-700.css';
import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import '@fontsource/barlow-semi-condensed/latin-800.css';
import './styles.css';
import './theme';
import { useLiveQuery } from 'dexie-react-hooks';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { registerSW } from 'virtual:pwa-register';
import { Add } from './add/Add';
import { startSync } from './api';
import { db, type Me } from './db';
import { loadRules } from './rules';
import { Apps } from './screens/Apps';
import { Colours, EditColour } from './screens/Colours';
import { Connect } from './screens/Connect';
import { Freeze } from './screens/Freeze';
import { History } from './screens/History';
import { EditItem, Item, MoveItem } from './screens/Item';
import { Invite, Settings } from './screens/Settings';
import { Soon } from './screens/Soon';
import { Stock } from './screens/Stock';
import { FirstSync, Join, Ready, SignIn, StickerChoice, YourName } from './screens/Welcome';

function App() {
  const s = useLiveQuery(async () => {
    const [me, out, ready, stickers, cursor] = await Promise.all([db.kv.get('me'), db.kv.get('signed_out'), db.kv.get('ready'), db.settings.get('stickers'), db.kv.get('cursor')]);
    return { me: me?.value as Me | undefined, out: !!out, ready: !!ready, chosen: !!stickers, synced: !!cursor };
  }, []);
  if (!s) return <div className="screen" />;
  return (
    <Routes>
      <Route path="/join/:token" element={<Join />} />
      <Route path="/connect" element={<Connect me={s.me} out={s.out} />} />
      <Route path="*" element={<Inside {...s} />} />
    </Routes>
  );
}

function Inside({ me, out, ready, chosen, synced }: { me?: Me; out: boolean; ready: boolean; chosen: boolean; synced: boolean }) {
  if (!me || out) return <SignIn />;
  if (!me.user.name) return <YourName />;
  if (!synced && !chosen) return <FirstSync />;
  if (!chosen && me.user.role === 'owner') return <StickerChoice />;
  if (!ready) return <Ready />;
  return (
    <Routes>
      <Route path="/" element={<Stock />} />
      <Route path="/add/*" element={<Add />} />
      <Route path="/item/:id" element={<Item />} />
      <Route path="/item/:id/edit" element={<EditItem />} />
      <Route path="/item/:id/move" element={<MoveItem />} />
      <Route path="/item/:id/freeze" element={<Freeze />} />
      <Route path="/item/:id/defrost" element={<Freeze thaw />} />
      <Route path="/expiring" element={<Soon />} />
      <Route path="/history" element={<History />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/settings/invite" element={<Invite />} />
      <Route path="/settings/apps" element={<Apps />} />
      <Route path="/settings/stickers" element={<Colours />} />
      <Route path="/settings/stickers/:id" element={<EditColour />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

// New versions wait until the app is in the background, so they never interrupt adding.
const update = registerSW({
  onNeedRefresh() {
    const f = () => document.hidden && !location.pathname.startsWith('/add') && void update(true);
    document.addEventListener('visibilitychange', f);
  },
});

void loadRules().then(() => {
  startSync();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
});
