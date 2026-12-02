import { Platform, useWindowDimensions, View } from 'react-native';
import { useVisibleAnimationPhase } from '@/lib/useVisibleAnimationPhase';
import { TabRaccoonArt, type TabRaccoonScene } from './TabRaccoonArt';

/** The pose is decorative. Navigation and screen content are usable throughout the loop. */
export function TabRaccoon({ scene, size }: { scene: TabRaccoonScene; size?: number }) {
  const { width } = useWindowDimensions();
  const extent = size ?? (Platform.OS === 'web' && width >= 896 ? 122 : 86);
  const phase = useVisibleAnimationPhase(3600);
  return (
    <View testID={`clu-raccoon-${scene}`} aria-hidden accessible={false}
      importantForAccessibility="no-hide-descendants" pointerEvents="none"
      style={{ width: extent, height: extent, flexShrink: 0, alignSelf: 'center' }}>
      <TabRaccoonArt scene={scene} size={extent} phase={phase} />
    </View>
  );
}
