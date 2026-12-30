// Preloaded by `npm test`: no test may read or write the developer's real settings.json.
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.OPENCODE_TRIM_SETTINGS_PATH ??= join(tmpdir(), `opencode-trim-test-${randomUUID()}`, 'settings.json');
