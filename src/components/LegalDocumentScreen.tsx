import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { env } from '@/lib/env';
import { useMotionAllowed } from '@/lib/motionPreference';
import {
  LEGAL_DRAFT_DATE, LEGAL_DRAFT_NOTICE, privacyGuides, legalDocuments, productionTerms, privacyEmail, supportEmail, type LegalDocument, type LegalDocumentId,
} from '@/content/legalDocuments';
import ScreenHeader from './ScreenHeader';
import ProfileActionRow from './ProfileActionRow';

const publishedPrivacy: LegalDocument = {
  title: legalDocuments.privacy.title,
  introduction: 'Read how Marchosias uses your information, what other students can see and what happens when you leave Clu.',
  sections: [{
    title: 'Privacy questions', contact: 'privacy',
    paragraphs: ['Contact us about your information or to request account deletion. Keep passwords and verification codes private.'],
  }],
};

export default function LegalDocumentScreen({ documentId, onClose, onDocument }: {
  documentId: LegalDocumentId;
  onClose(): void;
  onDocument(id: LegalDocumentId): void;
}) {
  const production = env.appEnvironment === 'production';
  const showPolicyLinks = production && documentId === 'privacy';
  const document = production ? (showPolicyLinks ? publishedPrivacy : productionTerms) : legalDocuments[documentId];
  const other = documentId === 'privacy' ? 'terms' : 'privacy';
  const insets = useSafeAreaInsets();
  const motionAllowed = useMotionAllowed();
  const scroll = useRef<ScrollView>(null);
  const positions = useRef(new Map<string, number>());
  const [failedLink, setFailedLink] = useState<string>();
  const [mailError, setMailError] = useState(false);
  async function openGuide(url: string) {
    setFailedLink(undefined);
    try {
      await Linking.openURL(url);
    } catch {
      setFailedLink(url);
    }
  }
  async function openEmail(address: string, subject: string) {
    setMailError(false);
    try {
      const [recipient, domain] = address.split('@');
      await Linking.openURL(`mailto:${encodeURIComponent(recipient)}@${domain}?subject=${encodeURIComponent(subject)}`);
    } catch {
      setMailError(true);
    }
  }
  return <View style={styles.screen} accessibilityViewIsModal>
    <StatusBar style="light" />
    <ScreenHeader rowID="clu-profile-header-legal">
      <Text accessibilityRole="header" style={styles.headerTitle}>{document.title}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`Close ${document.title}`}
        onPress={onClose} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
        <Ionicons name="close" size={26} color="#FFFFFF" />
      </Pressable>
    </ScreenHeader>
    <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={[styles.content,
      { paddingBottom: Math.max(insets.bottom + 24, 40) }]} showsVerticalScrollIndicator>
      {!production && <View style={styles.notice}>
        <Text style={styles.noticeTitle}>Preview draft</Text>
        <Text style={styles.noticeText}>{LEGAL_DRAFT_NOTICE}</Text>
        <Text style={styles.version}>Updated {LEGAL_DRAFT_DATE}</Text>
      </View>}
      <Text style={styles.introduction}>{document.introduction}</Text>
      {showPolicyLinks ? <View style={styles.section}>
        <ProfileActionRow label="Open Clu privacy policy" icon="open-outline"
          onPress={() => openGuide('https://joinclu.app/privacy/')} />
        <ProfileActionRow label="Account deletion instructions" icon="open-outline"
          onPress={() => openGuide('https://joinclu.app/delete-account/')} />
        {failedLink && <View>
          <Text accessibilityLiveRegion="polite" style={styles.body}>Couldn’t open your browser. Copy the link below.</Text>
          <Text selectable style={styles.body}>{failedLink}</Text>
        </View>}
      </View> : <View style={styles.shortcuts}>
        {document.sections.map(({ title, shortcut }) => shortcut && (
          <Pressable key={title} accessibilityRole="button" accessibilityLabel={`Jump to ${title}`}
            style={({ pressed }) => [styles.shortcut, pressed && styles.pressed]}
            onPress={() => {
              const y = positions.current.get(title);
              if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(y - 12, 0), animated: motionAllowed });
            }}>
            <Text style={styles.shortcutLabel}>{shortcut}</Text>
          </Pressable>
        ))}
      </View>}
      {document.sections.map(section => {
        const privacy = section.contact === 'privacy';
        const address = privacy && !production ? privacyEmail : supportEmail;
        return <View key={section.title} style={styles.section}
          onLayout={event => { positions.current.set(section.title, event.nativeEvent.layout.y); }}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{section.title}</Text>
          {section.paragraphs.map(paragraph => (
            <View key={paragraph} style={styles.item}>
              <Text accessibilityElementsHidden aria-hidden style={styles.bullet}>•</Text>
              <Text selectable style={[styles.body, styles.itemText]}>{paragraph}</Text>
            </View>
          ))}
          {section.contact && <>
            <Text selectable style={styles.body}>{address}</Text>
            <ProfileActionRow label={privacy ? 'Email the privacy team' : 'Email Clu support'} icon="mail-outline"
              onPress={() => openEmail(address, privacy ? 'Clu privacy request' : 'Clu support')} />
            {mailError && <Text accessibilityLiveRegion="polite" style={styles.body}>
              Couldn’t open your email app. Copy the address above into a new email.
            </Text>}
          </>}
          {section.complaints && <>
            {privacyGuides.map(guide => (
              <ProfileActionRow key={guide.url} label={guide.label} icon="open-outline" onPress={() => openGuide(guide.url)} />
            ))}
            {failedLink && <Text selectable accessibilityLiveRegion="polite" style={styles.body}>
              Couldn’t open your browser. Copy this address to read the guide. {failedLink}
            </Text>}
          </>}
        </View>;
      })}
      <View style={styles.footer}>
        <ProfileActionRow label={`Read ${legalDocuments[other].title}`} icon={other === 'privacy' ? 'lock-closed-outline' : 'document-text-outline'}
          onPress={() => onDocument(other)} />
        <ProfileActionRow label="Back to top" icon="arrow-up-outline" chevron={false}
          onPress={() => scroll.current?.scrollTo({ y: 0, animated: motionAllowed })} />
      </View>
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FFFFFF' },
  headerTitle: { flex: 1, minWidth: 0, color: '#FFFFFF', fontSize: 22, lineHeight: 30, fontWeight: '800' },
  close: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', marginLeft: 12 },
  pressed: { opacity: 0.65 },
  scroll: { flex: 1 },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 24, gap: 24 },
  notice: { backgroundColor: '#FBF1F3', borderColor: '#E8CDD3', borderWidth: 1, borderRadius: 16, padding: 18, gap: 8 },
  noticeTitle: { color: '#9B1C31', fontSize: 16, lineHeight: 22, fontWeight: '800' },
  noticeText: { color: '#5F4249', fontSize: 15, lineHeight: 23 },
  version: { color: '#635C5C', fontSize: 13, lineHeight: 20 },
  introduction: { color: '#635C5C', fontSize: 16, lineHeight: 25 },
  shortcuts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  shortcut: { minHeight: 46, justifyContent: 'center', borderRadius: 12, paddingHorizontal: 12, backgroundColor: '#FBF1F3' },
  shortcutLabel: { fontSize: 15, color: '#92172C', fontWeight: '700' },
  section: { gap: 12 },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  itemText: { flex: 1 },
  bullet: { color: '#9B1C31', fontSize: 18, lineHeight: 26 },
  sectionTitle: { color: '#2B2525', fontSize: 20, lineHeight: 28, fontWeight: '800' },
  body: { color: '#3D3737', fontSize: 16, lineHeight: 26 },
  footer: { gap: 12, paddingTop: 8 },
});
