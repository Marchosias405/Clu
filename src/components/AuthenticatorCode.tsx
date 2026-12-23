import { Text, TextInput, View } from 'react-native';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';
import type { Authenticator } from '../lib/mfa';

type Props = {
  code: string;
  onChange(code: string): void;
  busy: boolean;
  submit(): void;
  label: string;
  factors?: Authenticator[];
  factorId?: string;
  onSelect?(id: string): void;
  onFocusChange?(focused: boolean): void;
};

export default function AuthenticatorCode({ code, onChange, busy, submit, label, factors, factorId, onSelect, onFocusChange }: Props) {
  const disabled = busy || code.length !== 6;
  return <View style={{ gap: 12 }}>
    {factors && factors.length > 1 && <>
      <Text style={styles.subheading}>Choose an authenticator</Text>
      {factors.map((factor, index) => <ModerationButton key={factor.id}
        title={factor.friendly_name || 'Authenticator ' + (index + 1)} primary={factorId === factor.id}
        disabled={busy} onPress={() => { onChange(''); onSelect?.(factor.id); }} />)}
    </>}
    <Text style={styles.value}>Authenticator code</Text>
    <TextInput accessibilityLabel="Authenticator code" value={code} editable={!busy}
      onFocus={() => onFocusChange?.(true)} onBlur={() => onFocusChange?.(false)}
      onChangeText={value => onChange(value.replace(/\D/g, '').slice(0, 6))}
      placeholder="000000" placeholderTextColor="#88797B" autoComplete="one-time-code"
      keyboardType="number-pad" autoCorrect={false} returnKeyType="done"
      style={[styles.input, { minHeight: 56, fontSize: 22, letterSpacing: 5, textAlign: 'center', textAlignVertical: 'center' }]}
      onSubmitEditing={() => { if (!disabled) submit(); }} />
    <ModerationButton title={busy ? 'Checking…' : label} primary disabled={disabled} onPress={submit} />
  </View>;
}
