import allowed from './recorder-free-targets.json';
import { webServiceEnvironment } from './browserEnvironment.web';
import type { InnoSageServiceId } from './ServiceConfig';

export const targets: Partial<Record<InnoSageServiceId, string>> = webServiceEnvironment() ? allowed : {};
