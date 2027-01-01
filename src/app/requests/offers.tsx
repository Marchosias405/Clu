import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ScreenHeader from '../../components/ScreenHeader';
import RequestOffers from '../../components/RequestOffers';
import { useAuth } from '../../context/AuthContext';

export default function OffersScreen() {
  const router = useRouter();
  const { user } = useAuth();
  return <KeyboardAvoidingView nativeID="clu-request-page-offers" style={styles.page}
    behavior={Platform.OS === 'android' ? 'height' : undefined}>
    <ScreenHeader rowID="clu-request-header-offers">
      <Pressable accessibilityRole="button" accessibilityLabel="Back to requests" hitSlop={12} onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/requests')}><Ionicons name="arrow-back" size={24} color="white" /></Pressable>
      <Text style={{ color: 'white', fontSize: 20, fontWeight: '800' }}>My offers</Text>
      <View style={{ width: 24 }} />
    </ScreenHeader>
    <ScrollView nativeID="clu-request-scroll-offers" contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <RequestOffers key={user?.id} />
    </ScrollView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: 'white' },
  content: { padding: 20, paddingBottom: 48 },
});
