import * as Effect from 'effect/Effect';
import { Alert } from 'react-native';

export const alerted = (title: string, message: string) => Effect.sync(() => Alert.alert(title, message));
