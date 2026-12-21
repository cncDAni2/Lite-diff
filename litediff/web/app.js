/* LiteDiff – felület */
'use strict';

window.addEventListener('error', e => showError(e.message));
window.addEventListener('unhandledrejection', e => showError(String((e.reason && e.reason.message) || e.reason)));
function showError(msg) {
  const b = document.getElementById('banner');
  if (!b) return;
  b.textContent = 'Hiba: ' + msg;
  b.classList.remove('hidden');
}

const BADGE = { new: '➕', modified: '✏️', deleted: '🗑️', renamed: '➡️', conflict: '⚠️' };
const BADGE_TITLE = { new: 'Új', modified: 'Módosított', deleted: 'Törölt', renamed: 'Átnevezett', conflict: 'Ütközés' };

const state = {
  repos: [],                 // [{path, name, branch, head, changes, error, compare}]
  collapsed: new Set(JSON.parse(localStorage.getItem('collapsed') || '[]')),
  selected: null,            // {kind: 'work'|'commit', repo, path, sha}
  current: null,             // {mode: 'work'|'commit'|'file', repo, change, bom, savedVersion, readOnly, baseRev, sha, single}
  sideBySide: localStorage.getItem('sideBySide') !== '0',
  wordWrap: localStorage.getItem('wordWrap') === '1',
  mdPreview: localStorage.getItem('mdPreview') === '1',   // Markdown-fájl megjelenítve (nem forrásként)
  revealPending: false,      // true: az első változásra ugrik; {line, end}: a megadott sorra (parancssorból)
  activeRepo: localStorage.getItem('activeRepo') || null,
  history: null,             // {repo, branch, base, base_source, commits, more}
  expanded: new Set(),       // kinyitott commitok (sha) az aktív repóban
  commitFiles: new Map(),    // sha -> fájlok (a commit tartalma nem változik, ezért nem kell üríteni)
  historyCache: new Map(),   // repó -> utoljára betöltött history (repóváltáskor azonnal ezt mutatjuk)
  expandedByRepo: new Map(), // repó -> kinyitott commitok
  historySeq: new Map(),     // repó -> a legutóbbi frissítési kérés sorszáma (a régebbi válasz eldobható)
  refreshing: new Set(),     // repók, amelyeknél épp háttérfrissítés fut
  loadingMore: false,
  fetching: new Set(),       // repók, amelyeknél épp kézi fetch fut (a ⟳ forog)
  allFiles: new Set(JSON.parse(localStorage.getItem('allFiles') || '[]')),  // repók a minden fájl nézetben
  tracked: new Map(),        // repó -> követett fájlok (minden fájl nézet)
  opened: new Set(JSON.parse(localStorage.getItem('opened') || '[]')),      // alapból zárt, kézzel kinyitott mappák
  multi: new Set(),          // többes kijelölés: work|repó|útvonal kulcsok
  anchor: null,              // a Shift+kattintásos kijelölés kiinduló sora
};

let api;
let monacoRef;
let diffEditor;
const $ = id => document.getElementById(id);

// ---------- indulás ----------
window.addEventListener('pywebviewready', start);

async function start() {
  api = window.pywebview.api;
  const width = parseInt(localStorage.getItem('sidebarWidth') || '0', 10);
  if (width) $('sidebar').style.width = width + 'px';
  const commitsHeight = parseInt(localStorage.getItem('commitsHeight') || '0', 10);
  if (commitsHeight) $('commits-section').style.height = commitsHeight + 'px';
  setupSplitter();
  setupHSplitter();
  setupButtons();
  await loadMonaco();
  state.repos = await api.repos();
  if (!state.repos.some(r => r.path === state.activeRepo)) state.activeRepo = state.repos.length ? state.repos[0].path : null;
  if (state.activeRepo) state.expandedByRepo.set(state.activeRepo, state.expanded);
  for (const r of state.repos) if (state.allFiles.has(r.path)) loadTracked(r.path);
  renderTree();
  loadHistory(true);
  setTimeout(prefetchHistories, 2000);
  setTimeout(checkUpdate, 1500);
  const request = await api.take_open_request();   // LiteDiff.exe "<fájl>" [--sor N]
  if (request) openPath(request);
}

// indulás után a háttérben, egymás után, kis szünetekkel lekérjük a többi repó commitlistáját is,
// hogy repóváltáskor már ne kelljen várni
async function prefetchHistories() {
  for (const repo of state.repos.slice()) {
    if (repo.error || repo.path === state.activeRepo) continue;
    if (state.historyCache.has(repo.path) || state.historySeq.has(repo.path)) continue;
    const seq = 1;
    state.historySeq.set(repo.path, seq);
    let res;
    try { res = await api.history(repo.path, 0, 50); } catch (e) { res = { ok: false }; }
    if (state.historySeq.get(repo.path) === seq) {   // közben nem kérte le más (pl. repóváltás)
      if (res.ok) {
        state.historyCache.set(repo.path, res);
        if (state.activeRepo === repo.path) { state.history = res; renderCommits(); }
      } else {
        state.historySeq.delete(repo.path);
      }
    }
    await new Promise(r => setTimeout(r, 400));
  }
}

// csak színezés kell: nincs hibaellenőrzés, így nincsenek piros hullámvonalak és piros jelek a görgetősávon,
// amik a törölt sorokkal összetéveszthetők
function disableDiagnostics(monaco) {
  const ts = monaco.languages.typescript;
  const off = { noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };
  try { ts.typescriptDefaults.setDiagnosticsOptions(off); ts.javascriptDefaults.setDiagnosticsOptions(off); } catch (e) {}
  try { monaco.languages.json.jsonDefaults.setDiagnosticsOptions({ validate: false }); } catch (e) {}
  for (const name of ['cssDefaults', 'scssDefaults', 'lessDefaults']) {
    try { monaco.languages.css[name].setOptions({ ...monaco.languages.css[name].options, validate: false }); } catch (e) {}
  }
  // minden más forrásból jövő jelölő is elmarad
  monaco.editor.setModelMarkers = () => {};
}

function loadMonaco() {
  return new Promise(resolve => {
    require.config({ paths: { vs: 'vendor/vs' } });
    require(['vs/editor/editor.main'], () => {
      monacoRef = window.monaco;
      disableDiagnostics(monacoRef);
      diffEditor = monacoRef.editor.createDiffEditor($('editor'), {
        theme: 'vs-dark',
        automaticLayout: true,
        renderSideBySide: state.sideBySide,
        wordWrap: state.wordWrap ? 'on' : 'off',
        originalEditable: false,
        readOnly: false,
        ignoreTrimWhitespace: false,
        renderOverviewRuler: true,
        minimap: { enabled: false },
        fontSize: 13,
        scrollBeyondLastLine: false,
        useInlineViewWhenSpaceIsLimited: false,
        hideUnchangedRegions: { enabled: false },
      });
      diffEditor.onDidUpdateDiff(() => {
        requestAnimationFrame(positionPreviewButton);
        const pending = state.revealPending;
        if (!pending) return;
        state.revealPending = false;
        if (pending.line) revealLine(pending.line, pending.end); else goToChange(1, true);
      });
      const modifiedEditor = diffEditor.getModifiedEditor();
      modifiedEditor.addCommand(monacoRef.KeyMod.CtrlCmd | monacoRef.KeyCode.KeyS, saveCurrent);
      modifiedEditor.addCommand(monacoRef.KeyCode.F7, () => goToChange(1));
      modifiedEditor.addCommand(monacoRef.KeyMod.Shift | monacoRef.KeyCode.F7, () => goToChange(-1));
      $('editor').classList.add('hidden');
      resolve();
    });
  });
}

// ---------- gombok, billentyűk, elválasztók ----------
function setupButtons() {
  setupHoverBelow();
  $('btn-add').onclick = async () => {
    const added = await api.add_repo_dialog();
    if (added.length) {
      state.repos = await api.repos();
      if (!state.activeRepo) setActiveRepo(added[0]);
      renderTree();
    }
  };
  $('btn-collapse').onclick = () => {
    const keys = allFolderKeys();
    const anyOpen = keys.some(k => !state.collapsed.has(k));
    state.collapsed = anyOpen ? new Set(keys) : new Set();
    if (anyOpen) state.opened.clear();
    persistCollapsed();
    renderTree();
  };
  $('btn-next').onclick = () => goToChange(1);
  $('btn-prev').onclick = () => goToChange(-1);
  $('btn-save').onclick = saveCurrent;
  $('btn-inline').onclick = () => {
    state.sideBySide = !state.sideBySide;
    localStorage.setItem('sideBySide', state.sideBySide ? '1' : '0');
    applySideBySide();
  };
  $('btn-wrap').classList.toggle('on', state.wordWrap);
  $('btn-wrap').onclick = () => {
    state.wordWrap = !state.wordWrap;
    localStorage.setItem('wordWrap', state.wordWrap ? '1' : '0');
    $('btn-wrap').classList.toggle('on', state.wordWrap);
    applyWordWrap();
  };
  $('btn-preview').onclick = toggleMarkdownPreview;
  setupPreviewLinks();
  $('commits-base').onclick = e => { e.stopPropagation(); pickBase(state.activeRepo, $('commits-base')); };
  $('btn-refresh-commits').onclick = e => { e.stopPropagation(); loadHistory(false); };
  window.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveCurrent(); }
    else if (e.key === 'F7') { e.preventDefault(); goToChange(e.shiftKey ? -1 : 1); }
  });
  // fájlkereső és szövegkereső; a rögzítési fázisban, hogy a Monaco és a böngésző (újratöltés) ne kapja meg
  window.addEventListener('keydown', e => {
    const key = (e.ctrlKey || e.metaKey) && e.shiftKey ? e.key.toLowerCase() : '';
    if (key === 'r' || key === 'f') {
      e.preventDefault();
      e.stopPropagation();
      if (key === 'r') fileSearch(); else textSearch();
    }
  }, true);
  $('tree').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); stepFile('#tree', e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'F2') { e.preventDefault(); renameSelected(); }
  });
  $('commits').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); stepFile('#commits', e.key === 'ArrowDown' ? 1 : -1); }
  });
}

// A Monaco saját tooltipjei (pl. a Ctrl+F keresőablak gombjain) a gomb fölé, rá is kerülhetnek: ilyenkor az egér
// a tooltipre kerül, az eltűnik, újra megjelenik, és villog. Ezért mindig a gomb alá tesszük őket.
function setupHoverBelow() {
  let target = null;
  document.addEventListener('mouseover', e => {
    target = e.target.closest('.monaco-editor .button, .monaco-editor .monaco-custom-toggle, .monaco-editor [aria-label]');
  }, true);
  const place = view => {
    if (!target || !target.isConnected || !view.querySelector('.workbench-hover')) return;
    const r = target.getBoundingClientRect();
    const parent = view.offsetParent ? view.offsetParent.getBoundingClientRect() : { top: 0, left: 0 };
    const w = view.offsetWidth;
    const left = Math.max(4, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 4));
    const top = Math.round(r.bottom + 6 - parent.top) + 'px';
    const leftPx = Math.round(left - parent.left) + 'px';
    if (view.style.top === top && view.style.left === leftPx && view.style.bottom === 'auto') return;  // ne legyen végtelen ciklus
    view.style.top = top;
    view.style.left = leftPx;
    view.style.bottom = 'auto';
  };
  new MutationObserver(muts => {
    for (const m of muts) {
      const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const view = node && node.closest('.context-view');
      if (view) place(view);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
}

function setupSplitter() {
  const splitter = $('splitter');
  splitter.addEventListener('mousedown', e => {
    e.preventDefault();
    splitter.classList.add('drag');
    const move = ev => { $('sidebar').style.width = Math.max(180, Math.min(ev.clientX, window.innerWidth - 300)) + 'px'; };
    const up = () => {
      splitter.classList.remove('drag');
      localStorage.setItem('sidebarWidth', parseInt($('sidebar').style.width, 10));
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
}

function setupHSplitter() {
  const splitter = $('hsplitter');
  splitter.addEventListener('mousedown', e => {
    e.preventDefault();
    splitter.classList.add('drag');
    const sidebar = $('sidebar').getBoundingClientRect();
    const move = ev => {
      const h = Math.max(60, Math.min(sidebar.bottom - ev.clientY, sidebar.height - 100));
      $('commits-section').style.height = h + 'px';
    };
    const up = () => {
      splitter.classList.remove('drag');
      localStorage.setItem('commitsHeight', parseInt($('commits-section').style.height, 10));
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
}

// ---------- segédek ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function findRepo(path) {
  return state.repos.find(r => r.path === path);
}

function relTime(ts) {
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return 'most';
  if (diff < 3600) return Math.floor(diff / 60) + ' perce';
  if (diff < 86400) return Math.floor(diff / 3600) + ' órája';
  if (diff < 86400 * 30) return Math.floor(diff / 86400) + ' napja';
  return new Date(ts * 1000).toLocaleDateString('hu-HU');
}

function shortRef(name) {
  return (name || '').replace(/^refs\/(heads|remotes)\//, '');
}

// ---------- fa (változások) ----------
function buildTree(changes) {
  const root = { dirs: new Map(), files: [] };
  for (const ch of changes) {
    const parts = ch.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [], changed: false });
      node = node.dirs.get(part);
      if (ch.status !== 'unchanged') node.changed = true;   // a minden fájl nézetben csak ezek nyílnak ki magától
    }
    node.files.push({ name: parts[parts.length - 1], change: ch });
  }
  return root;
}

function allFolderKeys() {
  const keys = [];
  for (const repo of state.repos) keys.push('repo:' + repo.path, ...repoFolderKeys(repo));
  return keys;
}

// egy repó mappáinak kulcsai (a repó saját sora nélkül)
function repoFolderKeys(repo) {
  const keys = [];
  const walk = (node, prefix) => {
    for (const [name, child] of node.dirs) {
      const p = prefix ? prefix + '/' + name : name;
      keys.push('dir:' + repo.path + '|' + p);
      walk(child, p);
    }
  };
  walk(buildTree(repoEntries(repo)), '');
  return keys;
}

// a repó sorának ⇕ gombja: ha a repó nyitva van és van benne nyitott mappa, mindent összecsuk (a repót is);
// különben a repót és minden mappáját kibontja
function toggleRepoFolders(repo) {
  const repoKey = 'repo:' + repo.path;
  const keys = repoFolderKeys(repo);
  const anyOpen = !state.collapsed.has(repoKey) && (!keys.length || keys.some(k => !state.collapsed.has(k)));
  if (anyOpen) {
    state.collapsed.add(repoKey);
    for (const k of keys) { state.collapsed.add(k); state.opened.delete(k); }
  } else {
    state.collapsed.delete(repoKey);
    for (const k of keys) state.collapsed.delete(k);   // mint a felső gomb: a minden fájl nézet zárt mappái zárva maradnak
  }
  persistCollapsed();
  renderTree();
}

function persistCollapsed() {
  localStorage.setItem('collapsed', JSON.stringify([...state.collapsed]));
  localStorage.setItem('opened', JSON.stringify([...state.opened]));
}

// a megjelenő fájlok: a változások, a minden fájl nézetben a nem módosított követett fájlokkal együtt
function repoEntries(repo) {
  const files = state.allFiles.has(repo.path) ? state.tracked.get(repo.path) : null;
  if (!files) return repo.changes;
  const known = new Set();
  for (const c of repo.changes) { known.add(c.path); if (c.orig_path) known.add(c.orig_path); }
  const rest = files.filter(p => !known.has(p)).map(p => ({ path: p, status: 'unchanged', orig_path: null }));
  return [...repo.changes, ...rest];
}

async function loadTracked(repoPath) {
  const res = await api.all_files(repoPath);
  if (!state.allFiles.has(repoPath)) return;
  state.tracked.set(repoPath, res.ok ? res.files : []);
  if (!res.ok) flash(res.error);
  renderTree();
}

function setAllFiles(repo, on) {
  if (on) state.allFiles.add(repo.path);
  else { state.allFiles.delete(repo.path); state.tracked.delete(repo.path); }
  localStorage.setItem('allFiles', JSON.stringify([...state.allFiles]));
  if (on) loadTracked(repo.path); else renderTree();
}

function toggleFolder(key, open, defaultOpen) {
  if (defaultOpen) { if (open) state.collapsed.add(key); else state.collapsed.delete(key); }
  else { if (open) state.opened.delete(key); else state.opened.add(key); }
  persistCollapsed();
  renderTree();
}

function toggle(key) {
  if (state.collapsed.has(key)) state.collapsed.delete(key); else state.collapsed.add(key);
  persistCollapsed();
  renderTree();
}

function renderTree() {
  const tree = $('tree');
  const scroll = tree.scrollTop;
  tree.innerHTML = '';
  $('empty-hint').classList.toggle('hidden', state.repos.length > 0);
  for (const repo of state.repos) {
    const repoKey = 'repo:' + repo.path;
    const open = !state.collapsed.has(repoKey);
    const row = el('div', 'row repo' + (repo.path === state.activeRepo ? ' active-repo' : ''));
    row.title = repo.path;

    const branchBtn = el('span', 'branch', '⎇ ' + repo.branch);
    branchBtn.title = 'Ág váltása';
    branchBtn.onclick = e => { e.stopPropagation(); showBranchMenu(repo, branchBtn); };

    const cmp = repo.compare;
    row.append(el('span', 'twisty', open ? '▼' : '▶'));
    if (cmp) {
      const mark = el('span', 'view-mark compare-mark', '⇄');
      mark.title = `Pull request nézet: összevetés a(z) ${shortRef(cmp.base || '?')} ággal (${cmp.source}). Jobbklikk: beállítás, kikapcsolás.`;
      row.append(mark);
    }
    if (state.allFiles.has(repo.path)) {
      const mark = el('span', 'view-mark all-mark', '▤');
      mark.title = 'Minden fájl nézet. Jobbklikk: kikapcsolás.';
      row.append(mark);
    }
    row.append(el('span', 'label', repo.name));
    if (repo.temp) {
      const mark = el('span', 'temp-mark', 'ideiglenes');
      mark.title = 'Parancssorból megnyitott fájl repója: csak erre a munkamenetre került a listába. Jobbklikk: megtartás.';
      row.append(mark);
    }
    row.append(branchBtn);
    if (repo.ahead || repo.behind) {
      const parts = [];
      if (repo.behind) parts.push('↓' + repo.behind);
      if (repo.ahead) parts.push('↑' + repo.ahead);
      const syncBtn = el('span', 'sync', parts.join(' '));
      syncBtn.title = `Szinkronizálás a(z) ${repo.upstream_name} ággal: ` +
        [repo.behind ? `${repo.behind} commit letöltése (pull)` : '', repo.ahead ? `${repo.ahead} commit feltöltése (push)` : '']
          .filter(Boolean).join(', ');
      syncBtn.onclick = e => { e.stopPropagation(); syncRepo(repo); };
      row.append(syncBtn);
    } else if (repo.upstream_name) {
      const fetchBtn = el('span', 'sync idle' + (state.fetching.has(repo.path) ? ' spinning' : ''));
      fetchBtn.append(el('span', 'spin-icon', '⟳'));  // csak az ikon forog, a gomb háttere nem
      fetchBtn.title = `Frissítés: a(z) ${repo.upstream_name} ág lekérése (fetch)`;
      fetchBtn.onclick = e => { e.stopPropagation(); fetchRepo(repo); };
      row.append(fetchBtn);
    }
    const actions = el('span', 'repo-actions');
    const fold = el('button', 'repo-fold', '⇕');
    fold.title = 'A repó összecsukása / kibontása (minden mappájával)';
    fold.onclick = e => { e.stopPropagation(); toggleRepoFolders(repo); };
    actions.append(fold);
    const remove = el('button', '', '✕');
    remove.title = 'Eltávolítás a listából (a mappához nem nyúl)';
    remove.onclick = async e => {
      e.stopPropagation();
      if (!repo.temp && !confirm(`Eltávolítod a(z) ${repo.name} repót a listából?`)) return;
      await api.remove_repo(repo.path);
      state.repos = state.repos.filter(r => r.path !== repo.path);
      if (state.activeRepo === repo.path) setActiveRepo(state.repos.length ? state.repos[0].path : null);
      renderTree();
    };
    actions.append(remove);
    row.append(actions, el('span', 'count', String(repo.changes.length)));
    setupRepoDrag(row, repo);
    row.onclick = () => { toggle(repoKey); activateRepoFromRow(repo.path); };
    row.oncontextmenu = e => { e.preventDefault(); repoMenu(e, repo); };
    tree.append(row);
    if (!open) continue;
    if (repo.error) { tree.append(el('div', 'error', repo.error)); continue; }
    if (cmp) {
      const info = cmp.error
        ? el('div', 'error', cmp.error)
        : el('div', 'compare-info', `Pull request nézet: ${shortRef(cmp.base)} óta (közös ős: ${(cmp.merge_base || '').slice(0, 8)})`);
      tree.append(info);
    }
    const entries = repoEntries(repo);
    if (!entries.length) { tree.append(el('div', 'clean', 'Nincs változás.')); continue; }
    renderNode(tree, repo, buildTree(entries), '', 1);
  }
  tree.scrollTop = scroll;
}

function renderNode(container, repo, node, prefix, depth) {
  const dirs = [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }));
  for (let [name, child] of dirs) {
    // egygyermekes mappák összevonása, mint a VS Code-ban
    let path = prefix ? prefix + '/' + name : name;
    while (child.files.length === 0 && child.dirs.size === 1) {
      const [nextName, nextChild] = child.dirs.entries().next().value;
      name += '/' + nextName;
      path += '/' + nextName;
      child = nextChild;
    }
    const key = 'dir:' + repo.path + '|' + path;
    // a minden fájl nézetben a változás nélküli mappák alapból zárva vannak
    const defaultOpen = !state.allFiles.has(repo.path) || child.changed;
    const open = defaultOpen ? !state.collapsed.has(key) : state.opened.has(key);
    const row = el('div', 'row folder' + (defaultOpen ? '' : ' status-unchanged'));
    row.style.paddingLeft = (depth * 12) + 'px';
    row.append(el('span', 'twisty', open ? '▼' : '▶'), el('span', 'label', name));
    row.onclick = () => toggleFolder(key, open, defaultOpen);
    container.append(row);
    if (open) renderNode(container, repo, child, path, depth + 1);
  }
  const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  for (const file of files) {
    const ch = file.change;
    const row = fileRow(file.name, ch, depth * 12 + 16);
    row.dataset.key = 'work|' + repo.path + '|' + ch.path;
    if (isSelected('work', repo.path, ch.path)) row.classList.add('selected');
    if (state.multi.has(row.dataset.key)) row.classList.add('multi');
    row.onclick = e => { $('tree').focus(); fileClick(e, repo, ch, row); };
    row.oncontextmenu = e => { e.preventDefault(); fileMenu(e, repo, ch); };
    row.fileInfo = { repo, ch };   // az F2-es átnevezéshez
    container.append(row);
  }
}

// F2: a kijelölt fájl átnevezése helyben, a sorban; a név (kiterjesztés nélkül) alapból kijelölve
function renameSelected() {
  const row = $('tree').querySelector('.row.file.selected') || $('tree').querySelector('.row.file.multi');
  if (row && row.fileInfo) renameInline(row, row.fileInfo.repo, row.fileInfo.ch);
}

function renameInline(row, repo, ch) {
  if (ch.status === 'deleted') { flash('Törölt fájl nem nevezhető át.'); return; }
  const label = row.querySelector('.label');
  if (!label || row.querySelector('.rename-input')) return;
  const oldName = ch.path.split('/').pop();
  const input = el('input', 'rename-input');
  input.value = oldName;
  input.spellcheck = false;
  label.replaceWith(input);
  input.focus();
  const dot = oldName.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : oldName.length);
  let done = false;
  const restore = () => { if (input.isConnected) input.replaceWith(label); $('tree').focus(); };
  const finish = async ok => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!ok || !name || name === oldName) { restore(); return; }
    const cur = state.current;
    const isOpen = cur && cur.mode === 'work' && cur.repo === repo.path && cur.change.path === ch.path;
    if (isOpen && isDirty()) { restore(); alert('A fájlban mentetlen módosítás van. Előbb mentsd (Ctrl+S), utána nevezd át.'); return; }
    input.disabled = true;
    const res = await api.rename_file(repo.path, ch.path, name);
    if (!res.ok) { restore(); alert('Az átnevezés nem sikerült:\n\n' + res.error); return; }
    if (isOpen) closeFile();
    restore();
    applyRepoResult(res);
    flash(`Átnevezve: ${oldName} → ${name}`);
    if (isOpen) {
      const fresh = findRepo(repo.path);
      const next = fresh && repoEntries(fresh).find(c => c.path === res.result);
      if (next) openFile(repo.path, next);
    }
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('click', e => e.stopPropagation());
  input.addEventListener('dblclick', e => e.stopPropagation());
  input.addEventListener('blur', () => finish(true));
}

function fileRow(name, ch, indent) {
  const row = el('div', 'row file status-' + ch.status);
  row.style.paddingLeft = indent + 'px';
  row.title = ch.orig_path ? `${ch.orig_path} → ${ch.path}` : ch.path;
  row.append(el('span', 'label', name));
  if (ch.orig_path) row.append(el('span', 'dir', '← ' + ch.orig_path.split('/').pop()));
  if (ch.status === 'unchanged') return row;
  const badge = el('span', 'badge', BADGE[ch.status] || '•');
  badge.title = BADGE_TITLE[ch.status] || ch.status;
  row.append(badge);
  return row;
}

// kattintás: megnyitás; Shift: tartomány kijelölése; Ctrl: egy fájl hozzáadása vagy elvétele
function fileClick(e, repo, ch, row) {
  const key = row.dataset.key;
  const prefix = `work|${repo.path}|`;
  if (e.shiftKey && state.anchor) {
    const rows = [...document.querySelectorAll('#tree .row.file')];
    const a = rows.findIndex(r => r.dataset.key === state.anchor);
    const b = rows.indexOf(row);
    if (a >= 0 && b >= 0) {
      state.multi = new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.dataset.key).filter(k => k.startsWith(prefix)));
      markMulti();
      return;
    }
  }
  if (e.ctrlKey || e.metaKey) {
    const s = state.selected;
    if (!state.multi.size && s && s.kind === 'work' && s.repo === repo.path) state.multi.add(prefix + s.path);
    if (state.multi.has(key)) state.multi.delete(key); else state.multi.add(key);
    state.anchor = key;
    markMulti();
    return;
  }
  state.multi.clear();
  state.anchor = key;
  markMulti();
  openFile(repo.path, ch);
}

function markMulti() {
  document.querySelectorAll('#tree .row.file').forEach(r => r.classList.toggle('multi', state.multi.has(r.dataset.key)));
}

function isSelected(kind, repo, path, sha) {
  const s = state.selected;
  return !!s && s.kind === kind && s.repo === repo && s.path === path && (kind !== 'commit' || s.sha === sha);
}

function markSelected() {
  document.querySelectorAll('#sidebar .row.selected').forEach(r => r.classList.remove('selected'));
  const s = state.selected;
  if (!s) return;
  const key = s.kind === 'commit' ? `commit|${s.repo}|${s.sha}|${s.path}` : `work|${s.repo}|${s.path}`;
  const row = [...document.querySelectorAll('#sidebar .row.file')].find(r => r.dataset.key === key);
  if (row) row.classList.add('selected');
}

function stepFile(scope, delta) {
  const rows = [...document.querySelectorAll(scope + ' .row.file')];
  if (!rows.length) return;
  let i = rows.findIndex(r => r.classList.contains('selected'));
  i = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + delta));
  rows[i].click();
  rows[i].scrollIntoView({ block: 'nearest' });
}

// ---------- aktív repó és commitok ----------
function activateRepoFromRow(path) {
  if (state.activeRepo === path) return;
  if (!closeFile()) return;
  setActiveRepo(path);
}

function setActiveRepo(path) {
  if (state.activeRepo === path && state.history && state.history.repo === path) return;
  state.activeRepo = path;
  if (path) localStorage.setItem('activeRepo', path); else localStorage.removeItem('activeRepo');
  // amit már ismerünk, azt azonnal mutatjuk, a frissítés a háttérben fut
  state.history = path ? state.historyCache.get(path) || null : null;
  if (path && !state.expandedByRepo.has(path)) state.expandedByRepo.set(path, new Set());
  state.expanded = path ? state.expandedByRepo.get(path) : new Set();
  document.querySelectorAll('#tree .row.repo').forEach(r => r.classList.toggle('active-repo', r.title === path));
  renderCommits();
  // a figyelő minden commitot, ágváltást és push/fetch-et jelez, így a meglévő lista mindig friss
  const cached = path ? state.historyCache.get(path) : null;
  if (!cached || cached.error || cached.stale) loadHistory(true);
}

async function loadHistory(reset, { more = false } = {}) {
  const repoPath = state.activeRepo;
  if (!repoPath) { state.history = null; renderCommits(); return; }
  const known = state.history && state.history.repo === repoPath && !state.history.error ? state.history : null;
  if (more) {
    if (state.loadingMore || !known) return;
    state.loadingMore = true;
    const res = await api.history(repoPath, known.commits.length, 50);
    state.loadingMore = false;
    if (!res.ok || state.historyCache.get(repoPath) !== known) return;
    known.commits.push(...res.commits);
    known.more = res.more;
    if (state.activeRepo === repoPath) renderCommits();
    return;
  }
  // frissítés: a már betöltött darabszámot kérjük le újra; a régi lista addig látszik
  const seq = (state.historySeq.get(repoPath) || 0) + 1;
  state.historySeq.set(repoPath, seq);
  state.refreshing.add(repoPath);
  updateRefreshButton();
  const limit = Math.max(50, known ? known.commits.length : 0);
  let res;
  try {
    res = await api.history(repoPath, 0, limit);
  } finally {
    if (state.historySeq.get(repoPath) === seq) state.refreshing.delete(repoPath);
    updateRefreshButton();
  }
  if (state.historySeq.get(repoPath) !== seq) return;   // közben újabb frissítés indult
  const fresh = res.ok ? res : { repo: repoPath, error: res.error, commits: [] };
  state.historyCache.set(repoPath, fresh);
  if (state.activeRepo !== repoPath) return;
  state.history = fresh;
  renderCommits();
}

function updateRefreshButton() {
  const btn = $('btn-refresh-commits');
  const busy = !!state.activeRepo && state.refreshing.has(state.activeRepo);
  btn.classList.toggle('spin', busy);
  btn.disabled = !state.activeRepo;
  btn.title = busy ? 'Commitok frissítése folyamatban' : 'Commitok frissítése';
}

function renderCommits() {
  const box = $('commits');
  const scroll = box.scrollTop;
  box.innerHTML = '';
  const repo = findRepo(state.activeRepo);
  const h = state.history;
  $('commits-repo').textContent = repo ? `${repo.name} ⎇ ${repo.branch}` : '';
  // az alapág csak ikon; a neve a súgóban látszik
  const baseBtn = $('commits-base');
  baseBtn.classList.toggle('hidden', !(h && h.repo === state.activeRepo && !h.error));
  baseBtn.title = h && h.base ? `Alapág: ${shortRef(h.base)} (${h.base_source})\nKattints a módosításhoz.` : 'Alapág – kattints a beállításhoz';
  updateRefreshButton();
  if (!repo) { box.append(el('div', 'clean', 'Kattints egy repóra.')); return; }
  if (!h) { box.append(el('div', 'clean', 'Betöltés')); return; }
  if (h.error) { box.append(el('div', 'error', h.error)); return; }
  for (const c of h.commits) {
    const open = state.expanded.has(c.sha);
    const row = el('div', 'row commit ' + (c.own ? 'own' : 'base'));
    row.title = `${c.short}  ${c.author}  ${new Date(c.time * 1000).toLocaleString('hu-HU')}\n\n${c.subject}${c.body ? '\n\n' + c.body : ''}`;
    row.append(el('span', 'twisty', open ? '▼' : '▶'));
    const mark = el('span', 'cmark', c.merge ? '⑂' : '●');
    row.append(mark, el('span', 'label', c.subject));
    if (c.unpushed) { const u = el('span', 'unpushed', '⬆'); u.title = 'Még nincs pusholva'; row.append(u); }
    row.append(el('span', 'meta', `${c.author.split(' ')[0]} · ${relTime(c.time)}`));
    row.onclick = () => toggleCommit(c);
    box.append(row);
    if (open) renderCommitFiles(box, c);
  }
  if (h.more) {
    const more = el('div', 'row more', 'Továbbiak betöltése');
    more.onclick = () => loadHistory(false, { more: true });
    box.append(more);
  }
  if (!h.commits.length) box.append(el('div', 'clean', 'Nincs commit.'));
  box.scrollTop = scroll;
}

async function toggleCommit(c) {
  if (state.expanded.has(c.sha)) { state.expanded.delete(c.sha); renderCommits(); return; }
  state.expanded.add(c.sha);
  if (!state.commitFiles.has(c.sha)) {
    renderCommits();
    const res = await api.commit_files(state.activeRepo, c.sha, c.parents[0] || null);
    state.commitFiles.set(c.sha, res.ok ? res.files : { error: res.error });
  }
  renderCommits();
}

function renderCommitFiles(box, c) {
  const files = state.commitFiles.get(c.sha);
  if (!files) { box.append(el('div', 'clean indent', 'Betöltés')); return; }
  if (files.error) { box.append(el('div', 'error', files.error)); return; }
  if (!files.length) { box.append(el('div', 'clean indent', 'Nincs fájlváltozás.')); return; }
  const repoPath = state.activeRepo;
  for (const f of files) {
    const parts = f.path.split('/');
    const name = parts.pop();
    const row = fileRow(name, f, 34);
    if (parts.length) row.insertBefore(el('span', 'dir', parts.join('/')), row.querySelector('.badge'));
    row.dataset.key = `commit|${repoPath}|${c.sha}|${f.path}`;
    if (isSelected('commit', repoPath, f.path, c.sha)) row.classList.add('selected');
    row.onclick = () => { $('commits').focus(); openCommitFile(repoPath, c, f); };
    box.append(row);
  }
}

// ---------- fájl megnyitása ----------
function languageFor(path) {
  const lower = path.toLowerCase();
  const name = lower.split('/').pop();
  for (const lang of monacoRef.languages.getLanguages()) {
    if ((lang.filenames || []).some(f => f.toLowerCase() === name)) return lang.id;
  }
  for (const lang of monacoRef.languages.getLanguages()) {
    if ((lang.extensions || []).some(ext => lower.endsWith(ext.toLowerCase()))) return lang.id;
  }
  return 'plaintext';
}

function isDirty() {
  const cur = state.current;
  if (!cur || cur.readOnly) return false;
  const model = diffEditor.getModel();
  return !!model && model.modified.getAlternativeVersionId() !== cur.savedVersion;
}

function closeFile() {
  if (isDirty() && !confirm('A fájlban mentetlen módosítás van. Eldobod?')) return false;
  const old = diffEditor && diffEditor.getModel();
  if (diffEditor) diffEditor.setModel(null);
  if (old) { old.original.dispose(); old.modified.dispose(); }
  state.current = null;
  state.selected = null;
  markSelected();
  applySideBySide();
  api.close_file();
  $('editor').classList.add('hidden');
  $('placeholder').classList.remove('hidden');
  $('placeholder').textContent = 'Válassz egy fájlt a bal oldali listából.';
  $('banner').classList.add('hidden');
  hideImageView();
  updateTitle();
  return true;
}

// single: változás nélküli fájl egy oszlopban (a két oldal azonos); line: erre a sorra ugrik és kiemeli
function showModels(data, path, readOnly, silent, { single = false, line = null, end = null, image = null } = {}) {
  const viewState = silent ? diffEditor.saveViewState() : null;
  const old = diffEditor.getModel();
  $('banner').classList.add('hidden');
  hideImageView();
  applySideBySide(single);
  if (data.binary) {
    diffEditor.setModel(null);
    if (old) { old.original.dispose(); old.modified.dispose(); }
    $('editor').classList.add('hidden');
    if (image && isImagePath(path)) { $('placeholder').classList.add('hidden'); showImageView(image); return null; }
    $('placeholder').classList.remove('hidden');
    $('placeholder').textContent = 'Bináris fájl, nem jeleníthető meg.';
    return null;
  }
  const lang = languageFor(path);
  const original = monacoRef.editor.createModel(data.original, lang);
  const modified = monacoRef.editor.createModel(data.modified, lang);
  diffEditor.setModel({ original, modified });
  diffEditor.getModifiedEditor().updateOptions({ readOnly });
  if (old) { old.original.dispose(); old.modified.dispose(); }
  modified.onDidChangeContent(updateTitle);
  $('placeholder').classList.add('hidden');
  $('editor').classList.remove('hidden');
  if (viewState) diffEditor.restoreViewState(viewState);
  else if (line) {
    // azonnal, és a diff elkészülte után még egyszer (a betoldott törölt sorok elcsúsztathatják a nézetet)
    revealLine(line, end);
    state.revealPending = { line, end };
    setTimeout(() => { if (state.revealPending && state.revealPending.line === line) state.revealPending = false; }, 2000);
  } else state.revealPending = true;
  return modified;
}

// Sortörés mindkét oldalon. Egy oszlopos nézetben a Monaco a bal (eredeti) szerkesztő sortörését felülírja
// ("off"), és két oszlopra visszaváltva ezt nem oldja fel: ilyenkor csak a jobb oldal törne.
function applyWordWrap(single = !!(state.current && state.current.single)) {
  if (!diffEditor) return;
  diffEditor.updateOptions({ wordWrap: state.wordWrap ? 'on' : 'off' });
  if (state.sideBySide && !single) {
    diffEditor.getOriginalEditor().updateOptions({ wordWrapOverride1: 'inherit', wordWrapOverride2: 'inherit' });
  }
}

function applySideBySide(single = !!(state.current && state.current.single)) {
  if (diffEditor) diffEditor.updateOptions({ renderSideBySide: state.sideBySide && !single });
  applyWordWrap(single);   // a state.current itt még az előző fájl lehet
  $('btn-inline').disabled = single;
  setTimeout(positionPreviewButton, 50);
  $('btn-inline').title = single ? 'Változás nélküli fájl: egy oszlopban látszik' : 'Egymás mellett / egy oszlopban';
}

// a megadott sorra (vagy sortartományra) görget, és kiemeli
let lineHighlight = null;
function revealLine(line, end = null) {
  const model = diffEditor && diffEditor.getModel();
  if (!model) return;
  const editor = diffEditor.getModifiedEditor();
  const count = model.modified.getLineCount();
  const first = Math.max(1, Math.min(line, count));
  const last = Math.max(first, Math.min(end || first, count));
  if (lineHighlight) lineHighlight.clear();
  lineHighlight = editor.createDecorationsCollection([{
    range: new monacoRef.Range(first, 1, last, 1),
    options: { isWholeLine: true, className: 'line-target', linesDecorationsClassName: 'line-target-gutter',
      overviewRuler: { color: '#d7ba7d', position: monacoRef.editor.OverviewRulerLane.Full } },
  }]);
  editor.setPosition({ lineNumber: first, column: 1 });
  editor.revealLinesInCenter(first, last);
  editor.focus();
}

async function openFile(repoPath, change, { silent = false, line = null, end = null } = {}) {
  const cur = state.current;
  const same = cur && cur.mode === 'work' && cur.repo === repoPath && cur.change.path === change.path;
  if (!silent && same) { if (line) revealLine(line, end); return; }
  if (!silent && isDirty() && !confirm('A fájlban mentetlen módosítás van. Eldobod?')) return;
  if (!silent && state.activeRepo !== repoPath) setActiveRepo(repoPath);
  state.selected = { kind: 'work', repo: repoPath, path: change.path };
  markSelected();
  const repo = findRepo(repoPath);
  const baseRev = repo && repo.compare && repo.compare.merge_base ? repo.compare.merge_base : null;
  const data = await api.open_file(repoPath, change.path, change.orig_path, change.status, baseRev);
  const readOnly = change.status === 'deleted' || !data.exists;
  const single = change.status === 'unchanged';
  const image = { repo: repoPath, path: change.path, orig_path: change.orig_path, status: change.status, old_rev: baseRev || 'HEAD', new_rev: null };
  const modified = showModels(data, change.path, readOnly, silent, { single, line, end, image });
  state.current = {
    mode: 'work', repo: repoPath, change, bom: data.bom, baseRev, single,
    savedVersion: modified ? modified.getAlternativeVersionId() : 0, readOnly: readOnly || !modified,
  };
  updateTitle();
}

// ---------- parancssorból megnyitott fájl (LiteDiff.exe "<fájl>" [--sor N], vagy egy újabb indítás átadja) ----------
async function openPath(req) {
  const res = await api.locate(req.file);
  if (res.repo && !findRepo(res.repo.path)) { state.repos.push(res.repo); renderTree(); }
  if (!res.ok) { alert(res.error); return; }
  const opts = { line: req.line || null, end: req.end || null };
  if (!res.repo) { await openExternal(res.file, opts); return; }
  const repo = findRepo(res.repo.path);
  // változott fájl (vagy bekapcsolt minden fájl nézet): a fában is megmutatjuk; különben csak megnyitjuk, egy oszlopban
  if (res.change || state.allFiles.has(repo.path)) await revealFile(repo, res.path, res.change, opts);
  else await openFile(repo.path, { path: res.path, status: 'unchanged', orig_path: null }, opts);
}

// repón kívüli fájl: egy oszlopban, a meglévő szerkesztési lehetőséggel
async function openExternal(file, { line = null, end = null } = {}) {
  const cur = state.current;
  if (cur && cur.mode === 'file' && cur.file === file) { if (line) revealLine(line, end); return; }
  if (isDirty() && !confirm('A fájlban mentetlen módosítás van. Eldobod?')) return;
  state.selected = null;
  markSelected();
  const data = await api.open_path(file);
  const image = { repo: data.folder, path: data.name, orig_path: null, status: 'unchanged', old_rev: null, new_rev: null };
  const modified = showModels(data, data.name, !data.exists, false, { single: true, line, end, image });
  state.current = {
    mode: 'file', file, repo: data.folder, change: { path: data.name, status: 'unchanged', orig_path: null },
    bom: data.bom, single: true, savedVersion: modified ? modified.getAlternativeVersionId() : 0, readOnly: !data.exists || !modified,
  };
  updateTitle();
}

async function openCommitFile(repoPath, commit, file) {
  const cur = state.current;
  if (cur && cur.mode === 'commit' && cur.sha === commit.sha && cur.change.path === file.path) return;
  if (isDirty() && !confirm('A fájlban mentetlen módosítás van. Eldobod?')) return;
  state.selected = { kind: 'commit', repo: repoPath, path: file.path, sha: commit.sha };
  markSelected();
  const data = await api.open_commit_file(repoPath, commit.sha, commit.parents[0] || null, file.path, file.orig_path, file.status);
  showModels(data, file.path, true, false, { image: { repo: repoPath, path: file.path, orig_path: file.orig_path, status: file.status, old_rev: commit.parents[0] || null, new_rev: commit.sha } });
  state.current = { mode: 'commit', repo: repoPath, change: file, sha: commit.sha, short: commit.short, bom: false, savedVersion: 0, readOnly: true };
  updateTitle();
}

function updateTitle() {
  const cur = state.current;
  const title = $('file-title');
  title.innerHTML = '';
  if (!cur) { title.textContent = 'Nincs megnyitott fájl'; $('btn-save').disabled = true; return; }
  const dirty = isDirty();
  const parts = cur.change.path.split('/');
  if (dirty) title.append(el('span', 'dirty', '● '));
  title.append(document.createTextNode(parts.pop()));
  title.append(el('span', 'path', parts.join('/')));
  if (cur.mode === 'file') title.append(el('span', 'path', cur.repo), el('span', 'path', '(nincs git repóban)'));
  else if (cur.mode === 'commit') title.append(el('span', 'path', `(commit ${cur.short}, csak olvasható)`));
  else if (cur.baseRev) title.append(el('span', 'path', `(pull request nézet${cur.readOnly ? ', csak olvasható' : ''})`));
  else if (cur.readOnly) title.append(el('span', 'path', '(csak olvasható)'));
  else if (cur.single) title.append(el('span', 'path', '(nincs változás)'));
  $('btn-save').disabled = !dirty;
  applyPreview();
}

// ---------- Markdown-előnézet ----------
// A megnyitott .md fájl megjelenítve: változásnál egymás mellett az előző és a jelenlegi változat
// (sorszintű kiemelés nélkül), különben egyetlen oszlopban. A HTML-t a DOMPurify tisztítja,
// a relatív képeket a Python olvassa be a repóból, a külső hivatkozások a böngészőben nyílnak meg.
function isMarkdown(path) { return /\.(md|markdown|mdown|mkd)$/i.test(path || ''); }

function toggleMarkdownPreview() {
  const turningOn = !state.mdPreview;
  // a nézetváltás előtti hely: kódnézetből a szerkesztők felső sora, előnézetből a panelek felső forrássora
  const from = turningOn ? editorTopLines() : previewTopLines();
  state.mdPreview = turningOn;
  localStorage.setItem('mdPreview', state.mdPreview ? '1' : '0');
  if (turningOn) pendingPreviewLines = from;
  applyPreview();
  if (!turningOn && from) setTimeout(() => scrollEditorsToLines(from), 50);
}

let pendingPreviewLines = null;   // a következő rajzolás után ide görgetünk ({original, modified} forrássor)

function editorTopLines() {
  const model = diffEditor && diffEditor.getModel();
  if (!model || $('editor').classList.contains('hidden')) return null;
  const top = ed => {
    const ranges = ed.getVisibleRanges();
    return ranges.length ? ranges[0].startLineNumber : 1;
  };
  return { original: top(diffEditor.getOriginalEditor()), modified: top(diffEditor.getModifiedEditor()) };
}

function scrollEditorsToLines(lines) {
  if (!diffEditor || !diffEditor.getModel()) return;
  const ed = diffEditor.getModifiedEditor();
  const line = lines.modified != null ? lines.modified : mapLine(lines.original, 'original');
  ed.setScrollTop(ed.getTopForLineNumber(Math.max(1, Math.floor(line))));
}

// ---------- forrássor ↔ előnézet ----------
// minden legfelső szintű Markdown-blokk egy data-line (1-től számolt kezdősor) attribútumú divbe kerül
function renderMarkdown(text) {
  const tokens = window.marked.lexer(text, { gfm: true });
  let line = 1;
  let html = '';
  for (const token of tokens) {
    const lines = (token.raw.match(/\n/g) || []).length;
    if (token.type !== 'space') {
      const one = Object.assign([token], { links: tokens.links });
      html += `<div class="md-block" data-line="${line}" data-lines="${Math.max(1, lines)}">${window.marked.parser(one, { gfm: true })}</div>`;
    }
    line += lines;
  }
  return window.DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'iframe'], FORBID_ATTR: ['style'] });
}

// a panel blokkjai a panel tartalmához mért függőleges helyükkel
function paneBlocks(pane) {
  const base = pane.getBoundingClientRect().top - pane.scrollTop;
  return [...pane.querySelectorAll('.md-block')].map(b => {
    const r = b.getBoundingClientRect();
    return { line: +b.dataset.line, lines: +b.dataset.lines, top: r.top - base, height: r.height };
  });
}

// a panel tetején látható forrássor (törtszám: a blokkon belül arányosan)
function paneTopLine(pane) {
  const blocks = paneBlocks(pane);
  if (!blocks.length) return 1;
  const y = pane.scrollTop + 24;   // a ragadós címke alatt
  let i = blocks.findIndex(b => b.top + b.height > y);
  if (i < 0) i = blocks.length - 1;
  const b = blocks[i];
  if (y < b.top) {   // két blokk közötti hézagban
    const prev = blocks[i - 1];
    if (!prev) return b.line;
    const gapTop = prev.top + prev.height;
    return prev.line + prev.lines + (b.line - prev.line - prev.lines) * Math.max(0, (y - gapTop) / Math.max(1, b.top - gapTop));
  }
  return b.line + b.lines * Math.min(1, (y - b.top) / Math.max(1, b.height));
}

// a megadott forrássor a panel tetejére
function scrollPaneToLine(pane, line) {
  const blocks = paneBlocks(pane);
  if (!blocks.length) return;
  let i = blocks.length - 1;
  while (i > 0 && blocks[i].line > line) i--;
  const b = blocks[i];
  const frac = Math.max(0, Math.min(1, (line - b.line) / b.lines));
  pane.scrollTop = Math.max(0, b.top + frac * b.height - 24);
}

function previewTopLines() {
  const panes = [...$('preview').querySelectorAll('.md-pane')];
  if (!panes.length) return null;
  const out = {};
  for (const p of panes) out[p.dataset.side] = paneTopLine(p);
  return out;
}

// sorszám átszámítása a másik oldalra a diff változásai alapján (a változatlan szakaszok egy az egyben,
// a változások között arányosan)
function mapLine(line, fromSide) {
  const model = diffEditor && diffEditor.getModel();
  if (!model || line == null) return line;
  const anchors = [[1, 1]];
  for (const c of diffEditor.getLineChanges() || []) {
    const oS = c.originalEndLineNumber === 0 ? c.originalStartLineNumber + 1 : c.originalStartLineNumber;
    const oE = c.originalEndLineNumber === 0 ? oS : c.originalEndLineNumber + 1;
    const mS = c.modifiedEndLineNumber === 0 ? c.modifiedStartLineNumber + 1 : c.modifiedStartLineNumber;
    const mE = c.modifiedEndLineNumber === 0 ? mS : c.modifiedEndLineNumber + 1;
    anchors.push([oS, mS], [oE, mE]);
  }
  anchors.push([model.original.getLineCount() + 1, model.modified.getLineCount() + 1]);
  const [from, to] = fromSide === 'original' ? [0, 1] : [1, 0];
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1], b = anchors[i];
    if (line <= b[from]) {
      const span = b[from] - a[from];
      return span > 0 ? a[to] + (line - a[from]) * (b[to] - a[to]) / span : a[to];
    }
  }
  return line;
}

// a két előnézeti panel együtt görög (a másik oldal a megfelelő forrássorra áll)
let previewScrollLock = null;
function setupPaneSync(panes) {
  if (panes.length !== 2) return;
  for (const pane of panes) {
    pane.addEventListener('scroll', () => {
      if (previewScrollLock && previewScrollLock !== pane) return;
      previewScrollLock = pane;
      const other = panes.find(p => p !== pane);
      scrollPaneToLine(other, mapLine(paneTopLine(pane), pane.dataset.side));
      clearTimeout(setupPaneSync.timer);
      setupPaneSync.timer = setTimeout(() => { previewScrollLock = null; }, 80);
    });
  }
}

let previewTimer = null;
let previewKey = null;
const previewImages = new Map();   // repó|útvonal -> Promise<{ok, url}>

function applyPreview() {
  const cur = state.current;
  const model = diffEditor && diffEditor.getModel();
  const md = !!(cur && model && isMarkdown(cur.change.path));
  const show = md && state.mdPreview;
  $('btn-preview').classList.toggle('hidden', !md);
  $('btn-preview').classList.toggle('on', show);
  $('btn-preview').textContent = show ? 'Kódnézet' : 'Előnézeti mód';
  $('btn-preview').title = show ? 'Vissza a forráskódhoz' : 'A Markdown-fájl megjelenítve';
  for (const id of ['btn-prev', 'btn-next', 'btn-wrap']) $(id).classList.toggle('hidden', show);
  $('preview').classList.toggle('hidden', !show);
  if (model) $('editor').classList.toggle('hidden', show);
  requestAnimationFrame(positionPreviewButton);
  if (!show) {
    clearTimeout(previewTimer);
    if (previewKey !== null) { $('preview').innerHTML = ''; previewKey = null; previewImages.clear(); }
    return;
  }
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, previewKey === null ? 0 : 150);
}

// a gomb közepe a két oszlop határára kerül: kódnézetben az eredeti oldal jobb szélére, előnézetben a két panel közé
function positionPreviewButton() {
  const btn = $('btn-preview');
  if (btn.classList.contains('hidden')) return;
  const main = $('main').getBoundingClientRect();
  let x = main.left + main.width / 2;
  if (!$('preview').classList.contains('hidden')) {
    const second = $('preview').querySelector('.md-pane + .md-pane');
    if (second) x = second.getBoundingClientRect().left;
    else { const p = $('preview').getBoundingClientRect(); x = p.left + p.width / 2; }
  } else if (diffEditor && !$('editor').classList.contains('hidden')) {
    const orig = diffEditor.getOriginalEditor().getContainerDomNode().getBoundingClientRect();
    const mod = diffEditor.getModifiedEditor().getContainerDomNode().getBoundingClientRect();
    // egy oszlopban (változás nélküli fájl, vagy egy oszlopos nézet) a Monaco az eredeti oldalt nem rejti el, csak
    // keskenyre veszi: ilyenkor a gomb a szerkesztő közepére kerül, nem a két oldal határára
    const twoColumns = state.sideBySide && !(state.current && state.current.single);
    if (twoColumns && orig.width > 0 && mod.left > orig.left) x = (orig.right + mod.left) / 2;
    else { const ed = $('editor').getBoundingClientRect(); x = ed.left + ed.width / 2; }
  }
  btn.style.left = Math.round(x - main.left) + 'px';
}
new ResizeObserver(() => positionPreviewButton()).observe($('main'));

function renderPreview() {
  const cur = state.current;
  const model = diffEditor && diffEditor.getModel();
  if (!cur || !model || !state.mdPreview) return;
  const original = model.original.getValue();
  const modified = model.modified.getValue();
  const status = cur.change.status;
  const key = [cur.repo, cur.change.path, status, original, modified].join('\u0000');
  if (key === previewKey) return;
  const samePath = previewKey !== null && previewKey.startsWith(cur.repo + '\u0000' + cur.change.path + '\u0000');
  const scroll = samePath ? [...$('preview').querySelectorAll('.md-pane')].map(p => p.scrollTop) : [];
  if (!samePath) previewImages.clear();
  previewKey = key;
  let sides;
  if (status === 'deleted') sides = [['Törölt változat', original, 'original']];
  else if (cur.single || original === modified) sides = [[null, modified, 'modified']];
  else if (status === 'new' || !original) sides = [['Új fájl', modified, 'modified']];
  else sides = [['Előző', original, 'original'], ['Jelenlegi', modified, 'modified']];
  const root = $('preview');
  root.innerHTML = '';
  root.classList.toggle('two', sides.length === 2);
  sides.forEach(([label, text, side], i) => {
    const pane = el('div', 'md-pane');
    pane.dataset.side = side;
    if (label) pane.append(el('div', 'md-label', label));
    const body = el('div', 'md-body');
    if (text.trim()) body.innerHTML = renderMarkdown(text);
    else body.append(el('p', 'md-empty', '(üres)'));
    pane.append(body);
    root.append(pane);
    loadPreviewImages(body, cur);
    if (scroll[i]) pane.scrollTop = scroll[i];
  });
  const panes = [...root.querySelectorAll('.md-pane')];
  const lines = pendingPreviewLines;
  pendingPreviewLines = null;
  if (lines) {
    for (const pane of panes) {
      const side = pane.dataset.side;
      const other = side === 'original' ? 'modified' : 'original';
      const line = lines[side] != null ? lines[side] : mapLine(lines[other], other);
      if (line > 1) scrollPaneToLine(pane, line);
    }
  }
  setupPaneSync(panes);
  positionPreviewButton();
}

// a/b/../c -> a/c
function joinPath(dir, rel) {
  const out = [];
  for (const part of (dir ? dir + '/' + rel : rel).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return out.join('/');
}

function loadPreviewImages(body, cur) {
  const path = cur.change.path;
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  for (const img of body.querySelectorAll('img')) {
    const src = (img.getAttribute('src') || '').trim();
    if (/^data:image\//i.test(src)) continue;
    img.removeAttribute('src');   // a webes és a relatív címet a felület nem tölti be magától
    if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
      img.alt = (img.alt || src) + ' (külső kép, nem töltöm be)';
      continue;
    }
    let clean = src.split(/[?#]/)[0];
    try { clean = decodeURIComponent(clean); } catch (e) {}
    const rel = clean.startsWith('/') ? joinPath('', clean) : joinPath(dir, clean);
    const cacheKey = cur.repo + '|' + rel;
    if (!previewImages.has(cacheKey)) previewImages.set(cacheKey, api.read_image(cur.repo, rel).catch(() => ({ ok: false })));
    previewImages.get(cacheKey).then(res => {
      if (res && res.ok) img.src = res.url;
      else img.alt = (img.alt || rel) + ' (a kép nem található)';
    });
  }
}

// ---------- képnézet ----------
// Bináris képfájl: változásnál egymás mellett az előző és a jelenlegi kép, különben csak a kép;
// kattintásra eredeti méret / ablakhoz igazítva, a gombbal a Windows képnézegetőjében nyílik meg.
function isImagePath(path) { return /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(path || ''); }

let imageViewSeq = 0;
function hideImageView() {
  imageViewSeq++;
  $('image-view').classList.add('hidden');
  $('image-view').innerHTML = '';
}

// kattintásra eredeti méret: a kattintott képpont a kurzor alatt marad; vissza: ablakhoz igazítva, középen
function zoomImage(stage, img, e) {
  const rect = img.getBoundingClientRect();
  const fx = (e.clientX - rect.left) / rect.width;
  const fy = (e.clientY - rect.top) / rect.height;
  const zoomIn = !stage.classList.contains('actual');
  stage.classList.toggle('actual', zoomIn);
  if (!zoomIn) return;
  const after = img.getBoundingClientRect();
  stage.scrollLeft += after.left + fx * after.width - e.clientX;
  stage.scrollTop += after.top + fy * after.height - e.clientY;
}

// eredeti méretben egérrel húzva görgethető; ha húzás volt, az elengedés nem számít kattintásnak
function setupImagePan(stage) {
  stage.addEventListener('mousedown', e => {
    if (e.button !== 0 || !stage.classList.contains('actual')) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    let moved = false;
    const move = ev => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      moved = true;
      stage.classList.add('panning');
      stage.scrollLeft = start.left - dx;
      stage.scrollTop = start.top - dy;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      stage.classList.remove('panning');
      if (moved) { stage.dataset.dragged = '1'; setTimeout(() => delete stage.dataset.dragged, 0); }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
}

function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

async function showImageView(req) {
  const seq = ++imageViewSeq;
  const root = $('image-view');
  root.innerHTML = '';
  root.classList.remove('hidden');
  root.append(el('div', 'img-loading', 'Kép betöltése…'));
  let res;
  try { res = await api.image_view(req.repo, req.path, req.orig_path, req.status, req.old_rev, req.new_rev); }
  catch (e) { res = { ok: false, error: String(e) }; }
  if (seq !== imageViewSeq) return;   // közben másik fájl nyílt meg
  root.innerHTML = '';
  if (!res.ok) { root.append(el('div', 'img-loading', res.error || 'A kép nem jeleníthető meg.')); return; }
  const sides = [];
  const same = res.original && res.modified && res.original.url === res.modified.url;
  if (res.original && res.modified && !same) sides.push(['Előző', res.original], ['Jelenlegi', res.modified]);
  else if (res.modified) sides.push([req.status === 'new' ? 'Új kép' : null, res.modified]);
  else if (res.original) sides.push(['Törölt kép', res.original]);
  if (!sides.length) { root.append(el('div', 'img-loading', 'A kép üres vagy nem található.')); return; }
  root.classList.toggle('two', sides.length === 2);
  for (const [label, image] of sides) {
    const pane = el('div', 'img-pane');
    const bar = el('div', 'img-bar');
    if (label) bar.append(el('span', 'img-label', label));
    const info = el('span', 'img-info', formatBytes(image.size));
    bar.append(info);
    pane.append(bar);
    const stage = el('div', 'img-stage');
    if (image.error) stage.append(el('div', 'img-loading', image.error));
    else {
      const img = document.createElement('img');
      img.src = image.url;
      img.title = 'Kattints: eredeti méret / ablakhoz igazítva';
      img.onload = () => { info.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · ${formatBytes(image.size)}`; };
      img.draggable = false;
      img.onclick = e => { if (stage.dataset.dragged) { delete stage.dataset.dragged; return; } zoomImage(stage, img, e); };
      setupImagePan(stage);
      stage.append(img);
    }
    pane.append(stage);
    root.append(pane);
  }
  if (req.status !== 'deleted') {
    const open = el('button', 'img-open', 'Megnyitás a Windows képnézegetőjében');
    open.onclick = async () => {
      const r = await api.open_external(req.repo, req.path);
      if (!r.ok) alert(r.error);
    };
    root.append(open);
  }
}

function setupPreviewLinks() {
  $('preview').addEventListener('click', e => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    const href = (a.getAttribute('href') || '').trim();
    if (/^(https?|mailto):/i.test(href)) api.open_url(href);
  });
}

function goToChange(delta, first = false) {
  if (!diffEditor || !diffEditor.getModel()) return;
  const changes = diffEditor.getLineChanges() || [];
  if (!changes.length) return;
  const editor = diffEditor.getModifiedEditor();
  const line = editor.getPosition() ? editor.getPosition().lineNumber : 1;
  const starts = changes.map(c => Math.max(1, c.modifiedStartLineNumber || c.modifiedEndLineNumber || 1));
  let target;
  if (first) target = starts[0];
  else if (delta > 0) target = starts.find(s => s > line) ?? starts[0];
  else target = [...starts].reverse().find(s => s < line) ?? starts[starts.length - 1];
  editor.setPosition({ lineNumber: target, column: 1 });
  editor.revealLineInCenter(target);
  if (!first) editor.focus();
}

async function saveCurrent() {
  const cur = state.current;
  if (!cur || cur.readOnly || !isDirty()) return;
  const model = diffEditor.getModel().modified;
  const version = model.getAlternativeVersionId();
  const res = await api.save_file(cur.repo, cur.change.path, model.getValue(), cur.bom);
  if (!res.ok) { alert('Mentési hiba: ' + res.error); return; }
  cur.savedVersion = version;
  $('banner').classList.add('hidden');
  updateTitle();
}

function showBanner(text, buttons) {
  const banner = $('banner');
  banner.innerHTML = '';
  banner.append(el('span', '', text));
  for (const [label, fn] of buttons) {
    const b = el('button', '', label);
    b.onclick = () => { banner.classList.add('hidden'); fn(); };
    banner.append(b);
  }
  banner.classList.remove('hidden');
}

async function reloadModified() {
  const cur = state.current;
  if (!cur || cur.mode === 'commit') return;
  const data = await api.reload_file(cur.repo, cur.change.path);
  const model = diffEditor.getModel();
  if (!model || data.binary) return;
  if (model.modified.getValue() === data.text) { cur.savedVersion = model.modified.getAlternativeVersionId(); updateTitle(); return; }
  const viewState = diffEditor.saveViewState();
  model.modified.setValue(data.text);
  cur.bom = data.bom;
  cur.savedVersion = model.modified.getAlternativeVersionId();
  diffEditor.restoreViewState(viewState);
  updateTitle();
}

// ---------- repók sorrendje húzással ----------
let dragRepo = null;

function setupRepoDrag(row, repo) {
  row.draggable = true;
  row.addEventListener('dragstart', e => {
    dragRepo = repo.path;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', repo.path);
  });
  row.addEventListener('dragend', () => {
    dragRepo = null;
    document.querySelectorAll('.row.repo').forEach(r => r.classList.remove('dragging', 'drop-before', 'drop-after'));
  });
  row.addEventListener('dragover', e => {
    if (!dragRepo || dragRepo === repo.path) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    row.classList.toggle('drop-before', before);
    row.classList.toggle('drop-after', !before);
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
  row.addEventListener('drop', async e => {
    e.preventDefault();
    if (!dragRepo || dragRepo === repo.path) return;
    const before = row.classList.contains('drop-before');
    const order = state.repos.map(r => r.path).filter(p => p !== dragRepo);
    let idx = order.indexOf(repo.path);
    if (!before) idx += 1;
    order.splice(idx, 0, dragRepo);
    state.repos.sort((a, b) => order.indexOf(a.path) - order.indexOf(b.path));
    dragRepo = null;
    renderTree();
    await api.reorder_repos(order);
  });
}

// ---------- ágválasztó (ágváltás és alapág) ----------
let branchMenu = null;

function closeBranchMenu() {
  if (branchMenu) { branchMenu.remove(); branchMenu = null; }
}

async function branchPicker(repoPath, anchor, { onPick, extra = [], markCurrent = null, header = null }) {
  closeBranchMenu();
  closeContextMenu();
  const menu = el('div', 'branch-menu');
  branchMenu = menu;
  const filter = el('input', 'branch-filter');
  filter.placeholder = 'Ág keresése';
  const list = el('div', 'branch-list');
  list.append(el('div', 'branch-info', 'Betöltés'));
  if (header) menu.append(header);
  menu.append(filter, list);
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 360)) + 'px';
  menu.style.top = Math.min(r.bottom + 2, window.innerHeight - 200) + 'px';
  menu.addEventListener('mousedown', e => e.stopPropagation());
  filter.focus();

  const data = await api.branches(repoPath);
  if (branchMenu !== menu) return;
  if (data.error) { list.innerHTML = ''; list.append(el('div', 'branch-info error', data.error)); return; }
  const current = markCurrent === null ? data.current : markCurrent;

  const render = () => {
    const q = filter.value.trim().toLowerCase();
    list.innerHTML = '';
    for (const x of extra) {
      if (q && !x.label.toLowerCase().includes(q)) continue;
      const item = el('div', 'branch-item extra');
      item.append(el('span', 'check', ''), el('span', '', x.label));
      item.onclick = () => { closeBranchMenu(); x.onClick(); };
      list.append(item);
    }
    const section = (title, names, isRemote) => {
      const shown = names.filter(n => n.toLowerCase().includes(q));
      if (!shown.length) return;
      list.append(el('div', 'branch-section', title));
      for (const name of shown) {
        const item = el('div', 'branch-item' + (name === current ? ' current' : ''));
        item.append(el('span', 'check', name === current ? '✓' : ''), el('span', '', name));
        item.onclick = () => onPick(name, isRemote, name === current);
        list.append(item);
      }
    };
    section('Helyi ágak', data.local, false);
    section('Távoli ágak', data.remote, true);
    if (!list.children.length) list.append(el('div', 'branch-info', 'Nincs találat.'));
    const first = list.querySelector('.branch-item');
    if (first) first.classList.add('active');
  };
  filter.addEventListener('input', render);
  filter.addEventListener('keydown', e => {
    const items = [...list.querySelectorAll('.branch-item')];
    let i = items.findIndex(x => x.classList.contains('active'));
    if (e.key === 'Escape') closeBranchMenu();
    else if (e.key === 'Enter' && items[i]) items[i].click();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items[i]) items[i].classList.remove('active');
      i = Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      items[i].classList.add('active');
      items[i].scrollIntoView({ block: 'nearest' });
    }
  });
  render();
}

function showBranchMenu(repo, anchor) {
  branchPicker(repo.path, anchor, { onPick: (name, isRemote, isCurrent) => switchBranch(repo, name, isRemote, isCurrent) });
}

async function switchBranch(repo, name, isRemote, isCurrent) {
  if (isCurrent) { closeBranchMenu(); return; }
  const cur = state.current;
  if (cur && cur.repo === repo.path && isDirty() && !confirm('A megnyitott fájlban mentetlen módosítás van. Ágváltás előtt eldobod?')) return;
  closeBranchMenu();
  const res = await api.switch_branch(repo.path, name, isRemote);
  if (!res.ok) { alert('Az ágváltás nem sikerült:\n\n' + res.error); return; }
  if (cur && cur.repo === repo.path && diffEditor.getModel()) cur.savedVersion = diffEditor.getModel().modified.getAlternativeVersionId();
  applyRepoResult(res);
}

function pickBase(repoPath, anchor) {
  if (!repoPath) return;
  const h = state.history;
  const header = el('div', 'branch-header');
  header.append(el('span', 'branch-header-label', 'Jelenlegi alapág'),
    el('span', 'branch-header-name', h && h.base ? shortRef(h.base) : 'nincs'));
  if (h && h.base_source) header.append(el('span', 'branch-header-source', h.base_source));
  branchPicker(repoPath, anchor, {
    header,
    markCurrent: h ? shortRef(h.base) : '',
    extra: [{ label: '🔍 Automatikus felismerés', onClick: () => setBase(repoPath, null) }],
    onPick: name => { closeBranchMenu(); setBase(repoPath, name); },
  });
}

async function setBase(repoPath, name) {
  const info = await api.set_base(repoPath, name);
  window.liteDiff.onReposChanged([info]);
  if (state.activeRepo === repoPath) loadHistory(false);
}

// ---------- nézetek (pull request, minden fájl) a repó jobbklikk-menüjében ----------
async function setCompare(repo, on) {
  const info = await api.set_compare(repo.path, on);
  window.liteDiff.onReposChanged([info]);
}

function viewItems(e, repo) {
  const at = { getBoundingClientRect: () => ({ left: e.clientX, bottom: e.clientY }) };
  const items = [];
  if (state.allFiles.has(repo.path)) items.push({ label: '▤ Minden fájl mutatása kikapcsolása', on: true, onClick: () => setAllFiles(repo, false) });
  else items.push({ label: '▤ Minden fájl mutatása', onClick: () => setAllFiles(repo, true) });
  if (repo.compare) {
    items.push({ label: '⇄ Pull request nézet kikapcsolása', on: true, onClick: () => setCompare(repo, false) });
    items.push({ info: true, label: `⇄ Összevetés: ${shortRef(repo.compare.base || '?')} (${repo.compare.source})` });
    items.push({ label: '⎇ Alapág választása…', onClick: () => pickBase(repo.path, at) });
  } else {
    items.push({ label: '⇄ Pull request nézet', onClick: () => setCompare(repo, true) });
  }
  return items;
}

// ---------- fájlkereső (Ctrl+Shift+R: minden repó; a repó jobbklikk-menüje: csak az a repó) ----------
async function fileSearch(onlyRepo = null) {
  closeContextMenu();
  closeBranchMenu();
  const repos = state.repos.filter(r => !onlyRepo || r.path === onlyRepo);
  if (!repos.length) return;
  const menu = el('div', 'branch-menu file-search');
  branchMenu = menu;
  const filter = el('input', 'branch-filter');
  filter.placeholder = onlyRepo ? `Fájl keresése: ${repos[0].name}` : 'Fájl keresése minden repóban (fájlnév vagy útvonal része)';
  const list = el('div', 'branch-list');
  list.append(el('div', 'branch-info', 'Betöltés'));
  menu.append(filter, list);
  document.body.append(menu);
  menu.addEventListener('mousedown', e => e.stopPropagation());
  filter.focus();

  // a követett fájlok és a változások (új, nem követett fájlok is) egy listában
  const all = [];
  await Promise.all(repos.map(async repo => {
    const res = await api.all_files(repo.path);
    const byPath = new Map(repo.changes.map(c => [c.path, c]));
    const paths = new Set(res.ok ? res.files : []);
    for (const c of repo.changes) paths.add(c.path);
    for (const path of paths) {
      const slash = path.lastIndexOf('/');
      const name = path.slice(slash + 1);
      all.push({ repo, path, name, dir: slash >= 0 ? path.slice(0, slash) : '', change: byPath.get(path) || null });
    }
  }));
  if (branchMenu !== menu) return;
  const multiRepo = repos.length > 1;
  const LIMIT = 300;
  const ACTIVE_FIRST = 15;
  // csak a fájlnévben keres (filesearch.js): egybefüggő, szóelejes, végül szétszórt találatok
  const find = window.liteSearch.createSearcher(all, f => f.name, window.fzf.Fzf);

  const render = () => {
    list.innerHTML = '';
    if (!filter.value.trim()) { list.append(el('div', 'branch-info', `${all.length} fájl. Kezdj el gépelni.`)); return; }
    let hits = find(filter.value);
    // a kiválasztott (a commitlistán látszó) repó legjobb találatai elöl, utána vonal alatt a többi, illeszkedés szerint
    let splitAt = -1;
    if (multiRepo && state.activeRepo) {
      const top = hits.filter(h => h.item.repo.path === state.activeRepo).slice(0, ACTIVE_FIRST);
      if (top.length && top.length < hits.length) {
        const topSet = new Set(top);
        hits = [...top, ...hits.filter(h => !topSet.has(h))];
        splitAt = top.length;
      }
    }
    hits.slice(0, LIMIT).forEach(({ item: f, positions }, index) => {
      if (index === splitAt) list.append(el('div', 'fs-sep'));
      const item = el('div', 'branch-item fs-item' + (f.change ? ' status-' + f.change.status : ''));
      item.title = (multiRepo ? f.repo.name + ': ' : '') + f.path;
      item.append(highlightName(f.name, positions), el('span', 'fs-dir', (multiRepo ? f.repo.name + ' · ' : '') + f.dir));
      if (f.change) item.append(el('span', 'fs-badge', BADGE[f.change.status] || '•'));
      item.onclick = () => { closeBranchMenu(); revealFile(f.repo, f.path, f.change); };
      list.append(item);
    });
    if (!hits.length) list.append(el('div', 'branch-info', 'Nincs találat.'));
    else if (hits.length > LIMIT) list.append(el('div', 'branch-info', `+${hits.length - LIMIT} további találat, pontosíts.`));
    const first = list.querySelector('.branch-item');
    if (first) first.classList.add('active');
  };
  filter.addEventListener('input', render);
  filter.addEventListener('keydown', e => searchListKeys(e, list));
  render();
}

// a keresőablakok billentyűi: Esc bezár, a nyilak a találatok között lépnek, az Enter megnyitja a kijelöltet
function searchListKeys(e, list) {
  const items = [...list.querySelectorAll('.branch-item')];
  let i = items.findIndex(x => x.classList.contains('active'));
  if (e.key === 'Escape') closeBranchMenu();
  else if (e.key === 'Enter' && items[i]) items[i].click();
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) {
    e.preventDefault();
    if (items[i]) items[i].classList.remove('active');
    i = Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    items[i].classList.add('active');
    items[i].scrollIntoView({ block: 'nearest' });
  }
}

// ---------- szövegkereső (Ctrl+Shift+F: minden repó; a repó jobbklikk-menüje: csak az a repó) ----------
// A legutóbbi keresőszó megmarad, hogy egy találat megnyitása után a keresés újra elővehető legyen.
const textSearchState = { query: '', matchCase: false, seq: 0 };

function textSearch(onlyRepo = null) {
  closeContextMenu();
  closeBranchMenu();
  const repos = state.repos.filter(r => !r.error && (!onlyRepo || r.path === onlyRepo));
  if (!repos.length) return;
  const menu = el('div', 'branch-menu file-search text-search');
  branchMenu = menu;
  const bar = el('div', 'ts-bar');
  const filter = el('input', 'branch-filter');
  filter.placeholder = onlyRepo ? `Szöveg keresése: ${repos[0].name}` : 'Szöveg keresése minden repóban';
  filter.value = textSearchState.query;
  const caseBtn = el('button', 'ts-case' + (textSearchState.matchCase ? ' on' : ''), 'Aa');
  caseBtn.title = 'Kis- és nagybetű megkülönböztetése';
  bar.append(filter, caseBtn);
  const list = el('div', 'branch-list');
  menu.append(bar, list);
  document.body.append(menu);
  menu.addEventListener('mousedown', e => e.stopPropagation());
  filter.focus();
  filter.select();

  const multiRepo = repos.length > 1;
  const LIMIT = 1000;
  const ACTIVE_FIRST = 20;   // ennyi találat a kiválasztott repóból a vonal előtt
  const info = (text, cls = '') => el('div', 'branch-info' + cls, text);

  const render = (results, query) => {
    list.innerHTML = '';
    let total = 0, fileCount = 0, shown = 0, truncated = false;
    // fájlonkénti csoportok; a kiválasztott (a commitlistán látszó) repó első ACTIVE_FIRST találata elöl,
    // utána vonal alatt a többi: előbb a kiválasztott repó maradéka, aztán a többi repó
    const front = [], restActive = [], rest = [];
    const activeFirst = multiRepo && results.some(x => x.repo.path === state.activeRepo);
    let activeTaken = 0;
    for (const { repo, res } of results) {
      if (!res.ok) { list.append(info(`${repo.name}: ${res.error}`, ' error')); continue; }
      truncated = truncated || res.truncated;
      const byPath = new Map(repo.changes.map(c => [c.path, c]));
      for (const f of res.files) {
        fileCount++;
        total += f.matches.length;
        const group = { repo, f, change: byPath.get(f.path) || null, matches: f.matches };
        if (!activeFirst || repo.path !== state.activeRepo) { rest.push(group); continue; }
        const take = Math.min(f.matches.length, ACTIVE_FIRST - activeTaken);
        activeTaken += take;
        if (take > 0) front.push({ ...group, matches: f.matches.slice(0, take) });
        if (take < f.matches.length) restActive.push({ ...group, matches: f.matches.slice(Math.max(0, take)) });
      }
    }
    const ordered = [...front, ...restActive, ...rest];
    const splitAt = front.length && front.length < ordered.length ? front.length : -1;
    ordered.forEach(({ repo, f, change, matches }, index) => {
      if (shown >= LIMIT) { truncated = true; return; }
      if (index === splitAt) list.append(el('div', 'fs-sep'));
      const slash = f.path.lastIndexOf('/');
      const open = line => { closeBranchMenu(); revealFile(repo, f.path, change, { line }); };
      const head = el('div', 'ts-file' + (change ? ' status-' + change.status : ''));
      head.title = (multiRepo ? repo.name + ': ' : '') + f.path;
      head.append(el('span', 'fs-name label', f.path.slice(slash + 1)),
        el('span', 'fs-dir', (multiRepo ? repo.name + ' · ' : '') + (slash >= 0 ? f.path.slice(0, slash) : '')),
        el('span', 'ts-count', String(f.matches.length)));
      head.onclick = () => open(matches[0].line);
      list.append(head);
      for (const m of matches) {
        if (shown >= LIMIT) { truncated = true; break; }
        const item = el('div', 'branch-item ts-match');
        item.append(el('span', 'ts-line', String(m.line)), highlightText(m.text, query, textSearchState.matchCase));
        item.onclick = () => open(m.line);
        list.append(item);
        shown++;
      }
    });
    if (total) list.prepend(info(`${total} találat ${fileCount} fájlban` + (truncated ? ' (nem a teljes lista, pontosíts)' : '')));
    else if (!list.firstChild) list.append(info('Nincs találat.'));
    const first = list.querySelector('.branch-item');
    if (first) first.classList.add('active');
    list.scrollTop = 0;
  };

  const run = async () => {
    const query = filter.value;
    textSearchState.query = query;
    const seq = ++textSearchState.seq;   // a sorszám alapján a Python leállítja a korábbi, már nem kellő keresést
    if (query.trim().length < 2) { list.innerHTML = ''; list.append(info('Írj be legalább két karaktert.')); return; }
    if (!list.querySelector('.branch-item')) { list.innerHTML = ''; list.append(info('Keresés')); }
    const results = await Promise.all(repos.map(async repo =>
      ({ repo, res: await api.text_search(repo.path, query, textSearchState.matchCase, seq) })));
    if (branchMenu !== menu || seq !== textSearchState.seq) return;
    render(results, query);
  };

  let timer = null;
  filter.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 200); });
  filter.addEventListener('keydown', e => searchListKeys(e, list));
  caseBtn.onmousedown = e => e.preventDefault();   // a kurzor maradjon a keresőmezőben
  caseBtn.onclick = () => {
    textSearchState.matchCase = !textSearchState.matchCase;
    caseBtn.classList.toggle('on', textSearchState.matchCase);
    run();
  };
  run();
}

// a találati sor a keresett szöveg előfordulásainak kiemelésével
function highlightText(text, query, matchCase) {
  const span = el('span', 'ts-text');
  const hay = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  let at = 0;
  // ha a kisbetűsítés megváltoztatja a hosszt (ritka betűk), a pozíciók nem stimmelnének: akkor nincs kiemelés
  while (needle && hay.length === text.length) {
    const i = hay.indexOf(needle, at);
    if (i < 0) break;
    if (i > at) span.append(text.slice(at, i));
    span.append(el('span', 'fs-hl', text.slice(i, i + needle.length)));
    at = i + needle.length;
  }
  span.append(text.slice(at));
  return span;
}

// a fájlnév a talált betűk kiemelésével
function highlightName(name, positions) {
  const span = el('span', 'fs-name');
  let run = '', hl = false;
  const flush = () => { if (run) span.append(hl ? el('span', 'fs-hl', run) : document.createTextNode(run)); run = ''; };
  for (let i = 0; i < name.length; i++) {
    const h = positions.has(i);
    if (h !== hl) { flush(); hl = h; }
    run += name[i];
  }
  flush();
  return span;
}

// a fájl megnyitása és megmutatása a fában: ha nem változott, bekapcsolja a minden fájl nézetet, és kinyitja a mappáit
async function revealFile(repo, path, change, { line = null, end = null } = {}) {
  if (!change && !state.allFiles.has(repo.path)) {
    state.allFiles.add(repo.path);
    localStorage.setItem('allFiles', JSON.stringify([...state.allFiles]));
    await loadTracked(repo.path);
  }
  state.collapsed.delete('repo:' + repo.path);
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const key = 'dir:' + repo.path + '|' + parts.slice(0, i).join('/');
    state.collapsed.delete(key);
    state.opened.add(key);
  }
  persistCollapsed();
  await openFile(repo.path, change || { path, status: 'unchanged', orig_path: null }, { line, end });
  renderTree();
  markSelected();
  const key = 'work|' + repo.path + '|' + path;
  const row = [...document.querySelectorAll('#tree .row.file')].find(r => r.dataset.key === key);
  if (row) row.scrollIntoView({ block: 'center' });
}

// ---------- jobbklikk-menük ----------
let ctxMenu = null;

function closeContextMenu() {
  if (ctxMenu) { ctxMenu.remove(); ctxMenu = null; }
}

function showContextMenu(x, y, items) {
  closeContextMenu();
  closeBranchMenu();
  const menu = el('div', 'ctx-menu');
  ctxMenu = menu;
  menu.addEventListener('mousedown', e => e.stopPropagation());
  fillContextMenu(menu, items);
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
  return menu;
}

function fillContextMenu(menu, items) {
  menu.innerHTML = '';
  for (const item of items) {
    if (item === '-') { menu.append(el('div', 'ctx-sep')); continue; }
    const row = el('div', 'ctx-item' + (item.info ? ' info' : '') + (item.danger ? ' danger' : '') + (item.on ? ' on' : ''), item.label);
    if (item.hint) row.append(el('span', 'ctx-hint', item.hint));
    if (!item.info) row.onclick = () => { closeContextMenu(); item.onClick(); };
    menu.append(row);
  }
}

function applyRepoResult(res) {
  if (res && res.repo) window.liteDiff.onReposChanged([res.repo]);
}

async function repoMenu(e, repo) {
  const commitItem = { label: '✔️ Commit/push…', onClick: () => commitDialog(repo) };
  const views = viewItems(e, repo);
  const searchItem = { label: '🔍 Fájl keresése', hint: 'Ctrl+Shift+R', onClick: () => fileSearch(repo.path) };
  const textItem = { label: '🔍 Szöveg keresése', hint: 'Ctrl+Shift+F', onClick: () => textSearch(repo.path) };
  if (repo.temp) views.unshift({ label: '📌 Megtartás a repólistában', onClick: () => keepRepo(repo) }, '-');
  const menu = showContextMenu(e.clientX, e.clientY,
    [...views, '-', { info: true, label: '+/− sor statisztika betöltése' }, commitItem, '-', searchItem, textItem]);
  const st = await api.repo_stats(repo.path);
  if (ctxMenu !== menu) return;
  const items = [...views, '-'];
  if (!st.ok) items.push({ info: true, label: st.error });
  else {
    items.push({ info: true, label: `+${st.added}  −${st.deleted} sor (commitolatlan)` });
    if (st.behind) items.push({ info: true, label: `↓ ${st.behind} commit a távoliban (pull kell)` });
  }
  items.push(commitItem);
  if (st.ok && (st.ahead > 0 || !st.upstream)) {
    const label = st.upstream ? `⬆️ Push (${st.ahead} commit)` : '⬆️ Push (új ág)';
    items.push({ label, onClick: () => doPush(repo) });
  }
  items.push('-', searchItem, textItem);
  fillContextMenu(menu, items);
}

async function keepRepo(repo) {
  const info = await api.keep_repo(repo.path);
  window.liteDiff.onReposChanged([info]);
  flash(`A repólistába került: ${repo.name}`);
}

async function fetchRepo(repo) {
  if (state.fetching.has(repo.path)) return;
  state.fetching.add(repo.path);
  renderTree();
  flash(`Lekérés: ${repo.name}`, 60000);
  // legalább egy másodpercig forogjon, hogy látszódjon a frissítés
  const [res] = await Promise.all([api.fetch(repo.path), new Promise(r => setTimeout(r, 1000))]);
  state.fetching.delete(repo.path);
  if (res && res.repo) applyRepoResult(res); else renderTree();
  const r = (res && res.repo) || repo;
  const parts = [];
  if (r.behind) parts.push(`${r.behind} commit letölthető`);
  if (r.ahead) parts.push(`${r.ahead} commit pusholható`);
  flash(`${repo.name}: ${parts.length ? parts.join(', ') : 'szinkronban van'}`);
}

async function syncRepo(repo) {
  flash(`Távoli állapot lekérése: ${repo.name}`, 60000);
  const fresh = await api.fetch(repo.path);
  flash('', 1);
  if (fresh && fresh.repo) { applyRepoResult(fresh); repo = fresh.repo; }
  const ahead = repo.ahead || 0, behind = repo.behind || 0;
  if (!ahead && !behind) { flash(`${repo.name}: már szinkronban van a(z) ${repo.upstream_name} ággal.`); return; }
  const steps = [];
  if (behind && ahead) {
    steps.push(`• Pull rebase-szel: letölti a távoli ${behind} commitot, és a te ${ahead} helyi commitodat fölé teszi.`);
    steps.push('  A commitolatlan változásaidat közben félreteszi, majd visszarakja. Ütközésnél mindent visszaállít.');
  } else if (behind) {
    steps.push(`• Pull: letölti a távoli ${behind} commitot (fast-forward, a helyi commitjaidhoz nem nyúl).`);
  }
  if (ahead) steps.push(`• Push: feltölti a(z) ${ahead} helyi commitot a(z) ${repo.upstream_name} ágra.`);
  if (!confirm(`Szinkronizálás – ${repo.name}\nÁg: ${repo.branch} ⇄ ${repo.upstream_name}\n\n${steps.join('\n')}\n\nFolytatod?`)) return;
  flash(`Szinkronizálás folyamatban: ${repo.name}`, 120000);
  const res = await api.sync(repo.path);
  if (!res.ok) { flash('', 1); alert('A szinkronizálás nem sikerült:\n\n' + res.error); return; }
  applyRepoResult(res);
  flash(`Szinkronizálás kész: ${repo.name} (${res.result})`);
}

async function doPush(repo) {
  flash(`Push folyamatban: ${repo.name}`, 60000);
  const res = await api.push(repo.path);
  if (!res.ok) { flash('', 1); alert('A push nem sikerült:\n\n' + res.error); return; }
  applyRepoResult(res);
  flash(`Push kész: ${repo.name}`);
}

function fileMenu(e, repo, ch) {
  const prefix = `work|${repo.path}|`;
  let targets = [ch];
  if (state.multi.has(prefix + ch.path) && state.multi.size > 1) {
    // a kijelölt fájlok mindegyikére vonatkozik
    const paths = new Set([...state.multi].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)));
    targets = repoEntries(repo).filter(c => paths.has(c.path));
  } else if (state.multi.size) {
    state.multi.clear();
    markMulti();
  }
  const many = targets.length > 1;
  const revertable = targets.filter(c => c.status !== 'unchanged');
  const items = [];
  if (many) items.push({ info: true, label: `${targets.length} fájl kijelölve` }, '-');
  if (revertable.length) {
    items.push({ label: revertable.length > 1 ? `↶ Visszaállítás (${revertable.length} fájl)` : '↶ Visszaállítás', danger: true, onClick: () => revertFiles(repo, revertable) });
  }
  if (!many && ch.status !== 'deleted') {
    items.push({ label: '✏️ Átnevezés', hint: 'F2', onClick: () => {
      const row = [...document.querySelectorAll('#tree .row.file')].find(r => r.dataset.key === prefix + ch.path);
      if (row) renameInline(row, repo, ch);
    } });
  }
  items.push({ label: many ? '📋 Teljes útvonalak másolása' : '📋 Teljes útvonal másolása', onClick: async () => {
    const res = await api.copy_paths(repo.path, targets.map(c => c.path));
    if (res.ok) flash(many ? `Kimásolva: ${res.count} útvonal` : 'Kimásolva: ' + res.path); else alert(res.error);
  } });
  showContextMenu(e.clientX, e.clientY, items);
}

async function revertFiles(repo, list) {
  if (repo.compare) {
    alert('Pull request nézetben a visszaállítás nem elérhető. Kapcsold ki a nézetet, és ott állítsd vissza a commitolatlan változást.');
    return;
  }
  let question;
  if (list.length === 1) {
    const what = list[0].status === 'new' ? 'A fájl törlődik.' : 'A módosításai elvesznek.';
    question = `Biztosan visszaállítod a(z) ${list[0].path.split('/').pop()} fájlt?\n\n${what}`;
  } else {
    const shown = list.slice(0, 15).map(c => '• ' + c.path).join('\n');
    const rest = list.length > 15 ? `\n+ még ${list.length - 15} fájl` : '';
    question = `Biztosan visszaállítod ezt a(z) ${list.length} fájlt?\n\n${shown}${rest}\n\nAz új fájlok törlődnek, a többi módosításai elvesznek.`;
  }
  if (!confirm(question)) return;
  const cur = state.current;
  if (cur && cur.mode === 'work' && cur.repo === repo.path && list.some(c => c.path === cur.change.path) && diffEditor.getModel()) {
    cur.savedVersion = diffEditor.getModel().modified.getAlternativeVersionId();
  }
  const errors = [];
  let last = null;
  for (const c of list) {
    const res = await api.revert_file(repo.path, c.path, c.status, c.orig_path);
    if (res.ok) last = res; else errors.push(`${c.path}: ${res.error}`);
  }
  state.multi.clear();
  if (last) applyRepoResult(last); else renderTree();
  if (errors.length) alert('A visszaállítás nem sikerült:\n\n' + errors.join('\n'));
}

function commitDialog(repo) {
  const overlay = el('div', 'overlay');
  const box = el('div', 'dialog');
  const title = el('div', 'dialog-title', `Commit: ${repo.name} (⎇ ${repo.branch})`);
  const input = el('textarea', 'dialog-input');
  input.placeholder = 'Commit üzenet (Ctrl+Enter: commit)';
  const status = el('div', 'dialog-status', 'Minden commitolatlan változás bekerül a commitba.');
  const buttons = el('div', 'dialog-buttons');
  const btnCommit = el('button', 'primary', 'Commit');
  const btnPush = el('button', 'primary', 'Commit&Push');
  btnPush.title = 'Commit, majd push';
  const btnCancel = el('button', '', 'Mégse');
  buttons.append(btnCancel, btnCommit, btnPush);
  box.append(title, input, status, buttons);
  overlay.append(box);
  document.body.append(overlay);
  input.focus();
  const close = () => overlay.remove();
  const run = async andPush => {
    if (!input.value.trim()) { input.focus(); status.textContent = 'Írj commit üzenetet.'; return; }
    [btnCommit, btnPush, btnCancel, input].forEach(x => { x.disabled = true; });
    status.textContent = andPush ? 'Commit és push folyamatban' : 'Commit folyamatban';
    const res = await api.commit(repo.path, input.value, andPush);
    applyRepoResult(res);
    if (!res.ok) {
      [btnCommit, btnPush, btnCancel, input].forEach(x => { x.disabled = false; });
      status.textContent = '';
      alert(res.error);
      return;
    }
    close();
    flash(andPush ? `Commit és push kész: ${repo.name}` : `Commit kész: ${repo.name}`);
  };
  btnCancel.onclick = close;
  btnCommit.onclick = () => run(false);
  btnPush.onclick = () => run(true);
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); run(false); }
  });
}

// ---------- frissítés ----------
// induláskor megnézi a GitHubon a legutóbbi kiadást; ha újabb, felajánlja az EXE cseréjét
async function checkUpdate() {
  let info;
  try { info = await api.check_update(); } catch (e) { return; }
  if (info) updateDialog(info);
}

function updateDialog(info) {
  const overlay = el('div', 'overlay');
  const box = el('div', 'dialog');
  const title = el('div', 'dialog-title', 'Új verzió elérhető');
  const text = el('div', '', `LiteDiff ${info.version} (most: ${info.current})`);
  const notes = el('div', 'dialog-notes', info.notes || '');
  const status = el('div', 'dialog-status', '');
  const buttons = el('div', 'dialog-buttons');
  const btnCancel = el('button', '', 'Mégsem');
  const btnUpdate = el('button', 'primary', 'Frissítés');
  buttons.append(btnCancel, btnUpdate);
  box.append(title, text);
  if (info.notes) box.append(notes);
  box.append(status, buttons);
  overlay.append(box);
  document.body.append(overlay);
  btnUpdate.focus();
  const close = () => overlay.remove();
  btnCancel.onclick = close;
  btnUpdate.onclick = async () => {
    btnUpdate.disabled = btnCancel.disabled = true;
    const mb = info.size ? ` (${(info.size / 1048576).toFixed(1)} MB)` : '';
    status.textContent = `Letöltés${mb}, utána a LiteDiff újraindul.`;
    const res = await api.apply_update(info.url, info.size || 0);
    if (!res.ok) {
      btnUpdate.disabled = btnCancel.disabled = false;
      status.textContent = 'A frissítés nem sikerült: ' + res.error;
      return;
    }
    status.textContent = 'Kész, újraindítás.';
  };
  overlay.addEventListener('keydown', e => { if (e.key === 'Escape' && !btnCancel.disabled) close(); });
}

let flashTimer = null;
function flash(text, ms = 2500) {
  let t = document.getElementById('toast');
  if (!t) { t = el('div', ''); t.id = 'toast'; document.body.append(t); }
  t.textContent = text;
  // a fájl-összehasonlító bal felső sarkában, a fejléc alatt
  const main = $('main').getBoundingClientRect();
  const header = $('editor-header').getBoundingClientRect();
  t.style.left = (main.left + 12) + 'px';
  t.style.top = (header.bottom + 8) + 'px';
  t.style.maxWidth = Math.max(main.width - 24, 160) + 'px';
  t.classList.toggle('show', !!text);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => t.classList.remove('show'), ms);
}

document.addEventListener('mousedown', () => { closeContextMenu(); closeBranchMenu(); });
window.addEventListener('blur', () => { closeContextMenu(); closeBranchMenu(); });
document.addEventListener('contextmenu', e => { if (!e.target.closest('#editor')) e.preventDefault(); });

// ---------- Pythonból érkező értesítések ----------
window.liteDiff = {
  onReposChanged(infos) {
    const cur = state.current;
    let reopen = null;
    let historyChanged = false;
    for (const info of infos) {
      const i = state.repos.findIndex(r => r.path === info.path);
      if (i < 0) continue;
      const before = state.repos[i];
      state.repos[i] = info;
      if (state.allFiles.has(info.path) && (before.head !== info.head || before.branch !== info.branch)) loadTracked(info.path);
      if (before.head !== info.head || before.branch !== info.branch || before.upstream !== info.upstream) {
        // nem aktív repó listája elavult: megnyitáskor még látszik, és a háttérben frissül
        if (info.path === state.activeRepo) historyChanged = true; else if (state.historyCache.has(info.path)) state.historyCache.get(info.path).stale = true;
      }
      if (cur && cur.mode === 'work' && info.path === cur.repo) {
        const was = before.changes.find(c => c.path === cur.change.path);
        const now = info.changes.find(c => c.path === cur.change.path);
        const statusChanged = JSON.stringify(was || null) !== JSON.stringify(now || null);
        const baseChanged = JSON.stringify(before.compare || null) !== JSON.stringify(info.compare || null);
        // ágváltásnál, commit után vagy a nézet váltásakor az eredeti oldal is változhatott
        if (before.branch !== info.branch || before.head !== info.head || statusChanged || baseChanged) {
          reopen = now || { ...cur.change, status: cur.change.status === 'unchanged' ? 'unchanged' : 'modified', orig_path: null };
        }
      }
    }
    renderTree();
    renderCommits();
    if (historyChanged) loadHistory(false);
    if (reopen && !isDirty()) openFile(cur.repo, reopen, { silent: true });
  },
  openPath(req) { openPath(req); },
  onFileChanged(repo, path) {
    const cur = state.current;
    if (!cur || cur.mode === 'commit' || cur.repo !== repo || cur.change.path !== path) return;
    if (!isDirty()) { reloadModified(); return; }
    showBanner('A fájl kívülről módosult.', [
      ['Újratöltés (a módosításaid elvesznek)', reloadModified],
      ['Megtartom az enyémet', () => {}],
    ]);
  },
};
