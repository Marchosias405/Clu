import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { visibilitySwitchStates } from './visibilitySwitchStates';

export type ProfileVisibilitySettingProps = {
  label: string;
  hint: string;
  value: boolean;
  disabled: boolean;
  onValueChange: (value: boolean) => void;
  boxed?: boolean;
};

export default function ProfileVisibilitySetting({
  label, hint, value, disabled, onValueChange, boxed,
}: ProfileVisibilitySettingProps) {
  const state = value ? visibilitySwitchStates.visible : visibilitySwitchStates.hidden;
  return (
    <Pressable
      accessible
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={[styles.row, boxed ? styles.boxed : styles.social]}
    >
      <View style={styles.copy}>
        <Text style={[styles.title, boxed && styles.boxedTitle]}>{label}</Text>
        <Text style={[styles.hint, boxed && styles.boxedHint]}>{hint}</Text>
      </View>
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={[styles.track, value && styles.trackOn, disabled && styles.trackDisabled]}
      >
        <View style={styles.thumb}>
          <Image accessible={false} source={state.image} resizeMode="contain" fadeDuration={0} style={styles.portrait} />
        </View>
        <Text style={styles.stateLabel}>{boxed ? state.profileLabel : state.linkLabel}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  social: { minHeight: 62, marginTop: 8, gap: 14, paddingHorizontal: 4 },
  boxed: {
    marginTop: 24, gap: 16, borderWidth: 1, borderColor: '#E8DDDF',
    borderRadius: 12, padding: 15, backgroundColor: '#FBF8F8',
  },
  copy: { flexGrow: 1, flexShrink: 1, flexBasis: 138 },
  title: { fontSize: 14, fontWeight: '800', color: '#2B2525' },
  boxedTitle: { fontSize: 15 },
  hint: { marginTop: 2, fontSize: 11, lineHeight: 16, color: '#635C5C' },
  boxedHint: { marginTop: 3, fontSize: 12, lineHeight: 17 },
  track: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'center', minWidth: 100,
    padding: 3, borderRadius: 28, backgroundColor: '#62575A', marginLeft: 'auto',
  },
  trackOn: { flexDirection: 'row-reverse', backgroundColor: '#90283D' },
  trackDisabled: { opacity: 0.78 },
  thumb: { width: 38, height: 38, borderRadius: 19, overflow: 'hidden', backgroundColor: '#FFF1DC' },
  portrait: { width: '100%', height: '100%' },
  stateLabel: { flexGrow: 1, textAlign: 'center', paddingHorizontal: 4, fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
});
