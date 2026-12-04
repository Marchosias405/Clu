import { Image } from 'expo-image';
import { Platform, useWindowDimensions, View } from 'react-native';
import { useVisibleMotion } from '@/lib/useVisibleAnimationPhase';

const poses = {
  home: {
    rest: require('../assets/images/tab-raccoons/home-rest.webp'),
    loop: require('../assets/images/tab-raccoons/home-loop.webp'),
  },
  courses: {
    rest: require('../assets/images/tab-raccoons/courses-rest.webp'),
    loop: require('../assets/images/tab-raccoons/courses-loop.webp'),
  },
  requests: {
    rest: require('../assets/images/tab-raccoons/requests-rest.webp'),
    loop: require('../assets/images/tab-raccoons/requests-loop.webp'),
  },
  messages: {
    rest: require('../assets/images/tab-raccoons/messages-rest.webp'),
    loop: require('../assets/images/tab-raccoons/messages-loop.webp'),
  },
  profile: {
    rest: require('../assets/images/tab-raccoons/profile-rest.webp'),
    loop: require('../assets/images/tab-raccoons/profile-loop.webp'),
  },
};

/** Mount before the scroller so the artwork stays on the canvas as content passes over it. */
export function TabRaccoon({ scene }: { scene: keyof typeof poses }) {
  const { width, height } = useWindowDimensions();
  const wide = Platform.OS === 'web' && width >= 896;
  const extent = Math.round(Math.min(width * (wide ? 0.36 : 0.68), height * 0.54, wide ? 480 : 260));
  const animate = useVisibleMotion();
  const pose = poses[scene];
  return (
    <View testID={`clu-raccoon-${scene}`} aria-hidden accessible={false}
      importantForAccessibility="no-hide-descendants" pointerEvents="none"
      style={{ position: 'absolute', width: extent, height: extent,
        top: '55%', right: wide ? '12%' : '4%', marginTop: -extent / 2,
        opacity: wide ? 0.18 : 0.15 }}>
      <Image accessible={false} source={animate ? pose.loop : pose.rest} placeholder={pose.rest}
        contentFit="contain" placeholderContentFit="contain" transition={0}
        style={{ width: extent, height: extent }} />
    </View>
  );
}
