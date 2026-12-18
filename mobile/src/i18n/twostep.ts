/**
 * Login fix, part 5: the two step check screen's words in English, Nepali and Hindi (components/two-step-gate.tsx).
 * The screen also reuses common.sign_out, m.account.email_line and the Settings sign out question.
 */
import type { Bundle } from "./core";

export const twoStepEn: Bundle = {
  "m.twostep.title": "One more step to sign in",
  "m.twostep.body_named": "{workspace} asks for two step sign in. Add a passkey to your account and you're back in.",
  "m.twostep.body": "Your workspace asks for two step sign in. Add a passkey to your account and you're back in.",
  "m.twostep.how": "A passkey uses Face ID, your fingerprint or your device PIN. A secure Multies page opens here, and you may be asked to sign in again first.",
  "m.twostep.use_passkey": "Use Face ID, fingerprint or device PIN",
  "m.twostep.check_again": "Check again",
  "m.twostep.still": "Not done yet. Add the passkey to {email} on the page, then check again.",
  "m.twostep.failed": "Couldn't check just now. Try again in a moment.",
  "m.twostep.sign_out_loses": { one: "{count} change waiting to send from this phone will be lost.", other: "{count} changes waiting to send from this phone will be lost." },
};

export const twoStepNe: Bundle = {
  "m.twostep.title": "साइन इन गर्न अझै एउटा चरण",
  "m.twostep.body_named": "{workspace} ले दुई चरणको साइन इन माग्छ। आफ्नो खातामा पासकी थप्नुहोस्, अनि फेरि भित्र आउन सक्नुहुन्छ।",
  "m.twostep.body": "तपाईंको कार्यक्षेत्रले दुई चरणको साइन इन माग्छ। आफ्नो खातामा पासकी थप्नुहोस्, अनि फेरि भित्र आउन सक्नुहुन्छ।",
  "m.twostep.how": "पासकीले Face ID, तपाईंको फिंगरप्रिन्ट वा उपकरणको PIN प्रयोग गर्छ। सुरक्षित Multies पेज यहीँ खुल्छ, र पहिले फेरि साइन इन गर्न भनिन सक्छ।",
  "m.twostep.use_passkey": "Face ID, फिंगरप्रिन्ट वा उपकरणको PIN प्रयोग गर्नुहोस्",
  "m.twostep.check_again": "फेरि जाँच गर्नुहोस्",
  "m.twostep.still": "अझै भएको छैन। पेजमा {email} मा पासकी थप्नुहोस्, अनि फेरि जाँच गर्नुहोस्।",
  "m.twostep.failed": "अहिले जाँच गर्न सकिएन। एकछिनपछि फेरि प्रयास गर्नुहोस्।",
  "m.twostep.sign_out_loses": { one: "यो फोनबाट पठाउन बाँकी {count} परिवर्तन हराउनेछ।", other: "यो फोनबाट पठाउन बाँकी {count} परिवर्तनहरू हराउनेछन्।" },
};

export const twoStepHi: Bundle = {
  "m.twostep.title": "साइन इन के लिए एक और कदम",
  "m.twostep.body_named": "{workspace} दो चरण साइन इन माँगता है। अपने खाते में पासकी जोड़ें, फिर आप वापस अंदर होंगे।",
  "m.twostep.body": "आपका वर्कस्पेस दो चरण साइन इन माँगता है। अपने खाते में पासकी जोड़ें, फिर आप वापस अंदर होंगे।",
  "m.twostep.how": "पासकी Face ID, आपके फ़िंगरप्रिंट या डिवाइस PIN से काम करती है। एक सुरक्षित Multies पेज यहीं खुलता है, और पहले फिर से साइन इन करने को कहा जा सकता है।",
  "m.twostep.use_passkey": "Face ID, फ़िंगरप्रिंट या डिवाइस PIN इस्तेमाल करें",
  "m.twostep.check_again": "फिर से जाँचें",
  "m.twostep.still": "अभी पूरा नहीं हुआ। पेज पर {email} में पासकी जोड़ें, फिर दोबारा जाँचें।",
  "m.twostep.failed": "अभी जाँच नहीं हो सकी। थोड़ी देर में फिर कोशिश करें।",
  "m.twostep.sign_out_loses": { one: "इस फ़ोन से भेजने के लिए बचा {count} बदलाव खो जाएगा।", other: "इस फ़ोन से भेजने के लिए बचे {count} बदलाव खो जाएँगे।" },
};
