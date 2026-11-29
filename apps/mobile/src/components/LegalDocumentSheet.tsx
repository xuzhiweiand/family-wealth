/**
 * 应用内法律文本阅读页（用户协议 / 隐私政策）
 *
 * 内容随包内置（services/legal-content.ts），点击协议入口即在应用内打开，
 * 不跳外部浏览器、不依赖网络，确保"点击必有响应"。
 */

import { Modal, View, ScrollView, TouchableOpacity, StyleSheet } from 'react-native';
import { Text } from 'tamagui';
import { COLORS } from '../theme';
import { SERIF_CN_TEXT } from '../typography';
import { LEGAL_DOCUMENTS } from '../services/legal-content';
import { useLegalStore } from '../stores/legal-store';

export function LegalDocumentSheet() {
  const active = useLegalStore((s) => s.active);
  const close = useLegalStore((s) => s.close);
  const doc = active ? LEGAL_DOCUMENTS[active] : null;

  return (
    <Modal visible={!!doc} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.mask}>
        {doc ? (
          <View style={styles.card}>
            <Text
              fontSize={18}
              fontWeight="700"
              color={COLORS.ink}
              textAlign="center"
              letterSpacing={2}
              style={SERIF_CN_TEXT}
            >
              {doc.title}
            </Text>
            <Text fontSize={10.5} color={COLORS.faint} textAlign="center" marginTop={6} letterSpacing={1}>
              更新日期：{doc.updatedAt}
            </Text>

            <ScrollView
              style={styles.body}
              contentContainerStyle={styles.bodyContent}
              showsVerticalScrollIndicator
            >
              <Text fontSize={13} color={COLORS.text} lineHeight={22}>
                {doc.intro}
              </Text>
              {doc.sections.map((section) => (
                <View key={section.title} style={styles.section}>
                  <Text
                    fontSize={14}
                    fontWeight="700"
                    color={COLORS.ink}
                    lineHeight={22}
                    marginBottom={6}
                    letterSpacing={0.5}
                  >
                    {section.title}
                  </Text>
                  {section.paragraphs.map((paragraph, index) => (
                    <Text
                      key={`${section.title}-${index}`}
                      fontSize={13}
                      color={COLORS.text}
                      lineHeight={22}
                      marginBottom={6}
                    >
                      {paragraph}
                    </Text>
                  ))}
                </View>
              ))}
            </ScrollView>

            <TouchableOpacity
              style={styles.closeBtn}
              onPress={close}
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityLabel="我知道了"
            >
              <Text fontSize={15} fontWeight="600" color={COLORS.surface} textAlign="center" letterSpacing={2}>
                我知道了
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: {
    flex: 1,
    backgroundColor: 'rgba(7,42,31,0.52)',
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 48,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    paddingTop: 22,
    paddingHorizontal: 22,
    paddingBottom: 16,
    maxHeight: '100%',
    flex: 1,
  },
  body: {
    marginTop: 14,
    marginBottom: 12,
  },
  bodyContent: {
    paddingBottom: 8,
  },
  section: {
    marginTop: 16,
  },
  closeBtn: {
    height: 46,
    borderRadius: 14,
    backgroundColor: COLORS.ink,
    justifyContent: 'center',
  },
});
