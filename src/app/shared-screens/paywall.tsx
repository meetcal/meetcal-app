import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { PaywallView } from '@/components/paywall/PaywallView';

export default function PaywallScreen() {
  const { from, feature } = useLocalSearchParams<{ from?: string; feature?: string }>();
  return <PaywallView from={from} feature={feature} />;
}
