import { StyleSheet, Switch, Text, View } from 'react-native';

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
  return (
    <View style={[styles.row, boxed ? styles.boxed : styles.social]}>
      <View style={styles.copy}>
        <Text style={[styles.title, boxed && styles.boxedTitle]}>{label}</Text>
        <Text style={[styles.hint, boxed && styles.boxedHint]}>{hint}</Text>
      </View>
      <Switch
        accessibilityLabel={label}
        accessibilityHint={hint}
        style={styles.control}
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ false: '#D8D0D1', true: '#C98B95' }}
        thumbColor={value ? '#9B1C31' : '#FFFFFF'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  social: { minHeight: 62, marginTop: 8, gap: 14, paddingHorizontal: 4 },
  boxed: {
    marginTop: 24, gap: 16, borderWidth: 1, borderColor: '#E8DDDF',
    borderRadius: 12, padding: 15, backgroundColor: '#FBF8F8',
  },
  copy: { flexGrow: 1, flexShrink: 1, flexBasis: 180 },
  title: { fontSize: 14, fontWeight: '800', color: '#2B2525' },
  boxedTitle: { fontSize: 15 },
  hint: { marginTop: 2, fontSize: 11, lineHeight: 16, color: '#635C5C' },
  boxedHint: { marginTop: 3, fontSize: 12, lineHeight: 17 },
  control: { minHeight: 48, minWidth: 48 },
});
