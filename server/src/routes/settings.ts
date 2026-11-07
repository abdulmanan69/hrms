/**
 * Company settings shared across modules. Mounted at /api/v1/settings.
 *
 *   GET  /settings/lists                    the pick lists, their defaults, and which the user may add to
 *   PUT  /settings/lists                    replace one or more lists { name: [values] }   settings.manage
 *   POST /settings/lists/:name/items        add one value { value }   settings.manage or the module's manage permission
 *
 * The lists only feed dropdowns: the fields they fill stay free text.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/client.js';
import { can, requirePermission } from '../auth/plugin.js';
import type { AuthContext } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { getSetting, setSetting } from '../services/settings.js';
import {
  DEFAULT_LISTS,
  LIST_MANAGERS,
  LIST_MAX_ITEMS,
  LIST_NAMES,
  cleanListValue,
  cleanLists,
  isListName,
  listHas,
  type ListName,
  type ListSettings,
} from '../services/lists.js';

function canAddTo(auth: AuthContext, name: ListName): boolean {
  return can(auth, 'settings.manage') || can(auth, LIST_MANAGERS[name]);
}

async function readLists(): Promise<ListSettings> {
  const stored = await getSetting(db, 'lists');
  // only known lists, each always an array
  const out = {} as ListSettings;
  for (const n of LIST_NAMES) out[n] = Array.isArray(stored[n]) ? stored[n] : [...DEFAULT_LISTS[n]];
  return out;
}

function view(auth: AuthContext, lists: ListSettings) {
  return { lists, defaults: DEFAULT_LISTS, addable: LIST_NAMES.filter((n) => canAddTo(auth, n)) };
}

export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/lists', async (req) => view(req.auth, await readLists()));

  app.put('/lists', { preHandler: requirePermission('settings.manage') }, async (req) => {
    const changes = cleanLists(req.body);
    const before = await readLists();
    const after: ListSettings = { ...before, ...changes };
    const changed = (Object.keys(changes) as ListName[]).filter((n) => JSON.stringify(before[n]) !== JSON.stringify(after[n]));
    if (changed.length) {
      await setSetting(db, 'lists', after, req.auth.userId);
      await writeAudit(db, req, {
        action: 'update',
        entity: 'settings',
        entityId: 'lists',
        summary: `changed the pick ${changed.length === 1 ? 'list' : 'lists'}: ${changed.join(', ')}`,
        before: Object.fromEntries(changed.map((n) => [n, before[n]])),
        after: Object.fromEntries(changed.map((n) => [n, after[n]])),
      });
    }
    return view(req.auth, after);
  });

  app.post('/lists/:name/items', async (req) => {
    const { name } = z.object({ name: z.string() }).parse(req.params);
    if (!isListName(name)) throw new NotFoundError('No such list');
    if (!canAddTo(req.auth, name)) throw new ForbiddenError(`Missing permission: settings.manage or ${LIST_MANAGERS[name]}`);
    const value = cleanListValue((req.body as { value?: unknown } | null)?.value);
    const before = await readLists();
    if (listHas(before[name], value)) return view(req.auth, before);
    if (before[name].length >= LIST_MAX_ITEMS) throw new ValidationError(`A list holds at most ${LIST_MAX_ITEMS} values`);
    const after: ListSettings = { ...before, [name]: [...before[name], value] };
    await setSetting(db, 'lists', after, req.auth.userId);
    await writeAudit(db, req, {
      action: 'update',
      entity: 'settings',
      entityId: 'lists',
      summary: `added "${value}" to the ${name} list`,
      before: { [name]: before[name] },
      after: { [name]: after[name] },
    });
    return view(req.auth, after);
  });
}
