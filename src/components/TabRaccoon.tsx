import { Platform, useWindowDimensions, View } from 'react-native';
import { useVisibleAnimationPhase } from '@/lib/useVisibleAnimationPhase';
import { TabRaccoonArt, type TabRaccoonScene } from './TabRaccoonArt';

/** Mount before the scroller so the artwork stays on the canvas as content passes over it. */
export function TabRaccoon({ scene }: { scene: TabRaccoonScene }) {
  const { width, height } = useWindowDimensions();
  const wide = Platform.OS === 'web' && width >= 896;
  const extent = Math.round(Math.min(width * (wide ? 0.36 : 0.68), height * 0.54, wide ? 480 : 260));
  const phase = useVisibleAnimationPhase(3600);
  return (
    <View testID={`clu-raccoon-${scene}`} aria-hidden accessible={false}
      importantForAccessibility="no-hide-descendants" pointerEvents="none"
      style={{ position: 'absolute', width: extent, height: extent,
        top: '55%', right: wide ? '12%' : '4%', marginTop: -extent / 2,
        opacity: wide ? 0.18 : 0.15 }}>
      <TabRaccoonArt scene={scene} size={extent} phase={phase} />
    </View>
  );
}
