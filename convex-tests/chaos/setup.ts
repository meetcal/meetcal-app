import * as fc from 'fast-check';
import { chaosParameters } from './parameters';

fc.configureGlobal(chaosParameters(process.env));
