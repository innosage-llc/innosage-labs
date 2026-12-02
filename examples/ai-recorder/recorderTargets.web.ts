import allowed from './recorder-free-targets.json';
import { webServiceEnvironment } from './browserEnvironment.web';
import type { InnoSageServiceId } from './ServiceConfig';

const environment = webServiceEnvironment();
export const targets: Partial<Record<InnoSageServiceId, string>> = environment ? { [environment]: allowed[environment] } : {};
