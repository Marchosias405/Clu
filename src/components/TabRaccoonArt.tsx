import { Animated, Image, StyleSheet, View } from 'react-native';

// Each pose has a transparent body and one independently moving piece.
// Pivots and offsets use a 160-unit canvas, independent of display density.
const poses = {
  home: {
    body: require('../assets/images/tab-raccoons/home-body.png'),
    moving: require('../assets/images/tab-raccoons/home-moving.png'),
    pivot: [124, 89],
    angles: [0, -18, 9, -15, 0, 0, 0],
    lift: [0, 0, 0, 0, 0, 0, 0],
  },
  courses: {
    body: require('../assets/images/tab-raccoons/courses-body.png'),
    moving: require('../assets/images/tab-raccoons/courses-moving.png'),
    pivot: [118, 21],
    angles: [0, 13, -10, 7, 0, -3, 0],
    lift: [0, 0, 0, 0, 0, 0, 0],
  },
  requests: {
    body: require('../assets/images/tab-raccoons/requests-body.png'),
    moving: require('../assets/images/tab-raccoons/requests-moving.png'),
    pivot: [94, 108],
    angles: [0, -1, -2, -1, 0, 1, 0],
    lift: [0, -2, -3.5, -3, 0, 0, 0],
  },
  messages: {
    body: require('../assets/images/tab-raccoons/messages-body.png'),
    moving: require('../assets/images/tab-raccoons/messages-moving.png'),
    pivot: [81, 105],
    angles: [0, -9, 2, -7, 0, 1, 0],
    lift: [0, 1, 0, 1, 0, 0, 0],
  },
  profile: {
    body: require('../assets/images/tab-raccoons/profile-body.png'),
    moving: require('../assets/images/tab-raccoons/profile-moving.png'),
    pivot: [105, 109],
    angles: [0, -4, -6, -4, 0, 4, 0],
    lift: [0, -1, -2, -1, 0, 0, 0],
  },
};

export type TabRaccoonScene = keyof typeof poses;

// The loop seam and the reduced-motion midpoint both show the drawn pose.
const beats = [0, 0.12, 0.24, 0.37, 0.5, 0.72, 1];

export function TabRaccoonArt({ scene, phase, size }: {
  scene: TabRaccoonScene;
  phase: Animated.Value;
  size: number;
}) {
  const pose = poses[scene];
  const rotate = phase.interpolate({ inputRange: beats, outputRange: pose.angles.map(angle => `${angle}deg`) });
  const translateY = phase.interpolate({ inputRange: beats, outputRange: pose.lift.map(y => y * size / 160) });
  const [pivotX, pivotY] = pose.pivot;
  // Use layout points so Android doesn't misread fractional percentages and rotate around a distant joint.
  const transformOrigin = [pivotX * size / 160, pivotY * size / 160, 0];

  return (
    <View pointerEvents="none" accessible={false} aria-hidden importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}>
      <Image accessible={false} source={pose.body} resizeMode="contain" fadeDuration={0} style={styles.layer} />
      <Animated.Image accessible={false} source={pose.moving} resizeMode="contain" fadeDuration={0}
        style={[styles.layer, { transformOrigin, transform: [{ translateY }, { rotate }] }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
});
