import path from 'node:path';

import { configVersion, sameWorkspace } from '@ringko-ai/config';
import { bootHelper } from '@app/helper';

export function boot(): boolean {
  return bootHelper() && sameWorkspace('a', 'b') && configVersion.length > 0 && path.sep.length > 0;
}
