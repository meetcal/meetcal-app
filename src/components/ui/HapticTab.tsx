import { lightImpact } from '@/lib/haptics';
import { Pressable, type PressableProps } from 'react-native';

export function HapticTab(props: PressableProps) {
  return (
    <Pressable
      {...props}
      onPressIn={(ev) => {
        lightImpact();
        props.onPressIn?.(ev);
      }}
    />
  );
}
