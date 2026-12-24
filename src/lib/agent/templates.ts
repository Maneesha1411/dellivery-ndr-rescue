import { BRAND_CONFIGS, type BrandOutcome } from "@/config/brands";
import type { Language } from "./language";

export type ReasonCode =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "COD_NOT_READY"
  | "CUSTOMER_REFUSED"
  | "FUTURE_DELIVERY_REQUESTED";

export type TemplateKey =
  | "opening_CUSTOMER_NOT_REACHABLE"
  | "opening_ADDRESS_ISSUE"
  | "opening_COD_NOT_READY"
  | "opening_CUSTOMER_REFUSED"
  | "opening_FUTURE_DELIVERY_REQUESTED"
  | "ask_options_CUSTOMER_NOT_REACHABLE"
  | "ask_options_ADDRESS_ISSUE"
  | "ask_options_COD_NOT_READY"
  | "ask_options_CUSTOMER_REFUSED"
  | "ask_options_FUTURE_DELIVERY_REQUESTED"
  | "ask_slot"
  | "ask_line1"
  | "ask_landmark"
  | "ask_pincode"
  | "address_retry"
  | "invalid_pincode"
  | "unserviceable_pincode"
  | "invalid_date"
  | "confirm_reattempt"
  | "done_reattempt"
  | "confirm_address"
  | "confirm_address_and_reattempt"
  | "done_address"
  | "confirm_prepaid"
  | "done_prepaid"
  | "confirm_return"
  | "done_return"
  | "no_promise"
  | "off_topic_redirect"
  | "close_politely"
  | "opt_out_confirm"
  | "reminder"
  | "handoff_to_ops"
  | "request_saved"
  | "all_set"
  | "booking_status"
  | "booking_status_reattempt"
  | "booking_status_address"
  | "booking_status_prepaid"
  | "booking_status_rto"
  | "outcome_not_available"
  | "not_ordered_check"
  | "too_late"
  | "unclear";

export type TemplateVars = Partial<{
  brand: string;
  date: string | Date;
  slot: string;
  line1: string;
  landmark: string;
  pincode: string;
  opsContact: string;
  paymentLink: string | null;
  allowedOptions: string;
}>;

export const TEMPLATES: Record<TemplateKey, Record<Language, string>> = {
  opening_CUSTOMER_NOT_REACHABLE: {
    en: "Hi! Your {brand} order could not be delivered because you were unreachable. Would you like to schedule a re-attempt (tell us a day and morning/afternoon/evening) or return the order? Reply STOP to opt out.",
    hinglish:
      "Namaste! Aapka {brand} order deliver nahi ho paaya kyunki phone reach nahi hua. Kya aap re-attempt schedule karna chahenge (din aur subah/dopahar/shaam batayein) ya order wapas bhejna hai? Messages band karne ke liye STOP likhein.",
    hi: "नमस्ते! आपका {brand} ऑर्डर डिलीवर नहीं हो पाया क्योंकि आपसे संपर्क नहीं हो सका। क्या आप दोबारा डिलीवरी (दिन और सुबह/दोपहर/शाम बताएं) चाहते हैं या ऑर्डर वापस करना चाहते हैं? संदेश बंद करने के लिए STOP लिखें।",
    ta: "வணக்கம்! உங்களைத் தொடர்பு கொள்ள முடியாததால் உங்கள் {brand} ஆர்டரை டெலிவரி செய்ய முடியவில்லை. மறு முயற்சி (நாள் மற்றும் காலை/மதியம்/மாலை) வேண்டுமா அல்லது ஆர்டரைத் திருப்பி அனுப்ப வேண்டுமா? நிறுத்த STOP என அனுப்புங்கள்.",
  },
  opening_ADDRESS_ISSUE: {
    en: "Hi! Your {brand} delivery failed due to an address issue. Please share your house/flat number, street, landmark, and 6-digit pincode, or reply if you want to return the order. Reply STOP to opt out.",
    hinglish:
      "Namaste! Aapka {brand} order address ki wajah se deliver nahi ho paaya. Kripya apna house/flat number, street, landmark aur 6-digit pincode bhejein, ya return ke liye batayein. Messages band karne ke liye STOP likhein.",
    hi: "नमस्ते! पते की समस्या के कारण आपका {brand} ऑर्डर डिलीवर नहीं हो पाया। कृपया मकान/फ्लैट नंबर, गली, लैंडमार्क और 6 अंकों का पिनकोड भेजें, या ऑर्डर वापस करने के लिए बताएं। संदेश बंद करने के लिए STOP लिखें।",
    ta: "வணக்கம்! முகவரி சிக்கலால் உங்கள் {brand} ஆர்டர் டெலிவரி ஆகவில்லை. தயவுசெய்து வீடு/பிளாட் எண், தெரு, அடையாளம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும், அல்லது திருப்பி அனுப்பத் தெரிவிக்கவும். நிறுத்த STOP என அனுப்புங்கள்.",
  },
  opening_COD_NOT_READY: {
    en: "Hi! Your {brand} COD delivery could not be completed as cash was not ready. Would you like to pay online (prepaid) or schedule a re-attempt (day and morning/afternoon/evening)? Reply STOP to opt out.",
    hinglish:
      "Namaste! Cash ready na hone ke kaaran aapka {brand} COD order deliver nahi ho paaya. Kya aap online pay karna chahenge ya re-attempt schedule karein (din aur subah/dopahar/shaam)? Messages band karne ke liye STOP likhein.",
    hi: "नमस्ते! नकद तैयार न होने के कारण आपका {brand} COD ऑर्डर डिलीवर नहीं हो पाया। क्या आप ऑनलाइन भुगतान करना चाहेंगे या दोबारा डिलीवरी शेड्यूल करें (दिन और सुबह/दोपहर/शाम)? संदेश बंद करने के लिए STOP लिखें।",
    ta: "வணக்கம்! பணம் தயாராக இல்லாததால் உங்கள் {brand} COD ஆர்டர் டெலிவரி ஆகவில்லை. ஆன்லைனில் செலுத்த விரும்புகிறீர்களா அல்லது மறு முயற்சி (நாள் மற்றும் காலை/மதியம்/மாலை) வேண்டுமா? நிறுத்த STOP என அனுப்புங்கள்.",
  },
  opening_CUSTOMER_REFUSED: {
    en: "Hi! Our courier marked your {brand} order as refused. Would you like to schedule a re-attempt, or confirm returning the order? Reply STOP to opt out.",
    hinglish:
      "Namaste! Aapka {brand} order refuse mark hua hai. Kya aap re-attempt chahte hain ya order wapas bhejna confirm karein? Messages band karne ke liye STOP likhein.",
    hi: "नमस्ते! आपका {brand} ऑर्डर अस्वीकृत दर्ज हुआ है। क्या आप दोबारा डिलीवरी चाहते हैं या ऑर्डर वापस करने की पुष्टि करें? संदेश बंद करने के लिए STOP लिखें।",
    ta: "வணக்கம்! உங்கள் {brand} ஆர்டர் மறுக்கப்பட்டதாகப் பதிவாகியுள்ளது. மறு முயற்சி வேண்டுமா அல்லது ஆர்டரைத் திருப்பி அனுப்ப உறுதிப்படுத்துகிறீர்களா? நிறுத்த STOP என அனுப்புங்கள்.",
  },
  opening_FUTURE_DELIVERY_REQUESTED: {
    en: "Hi! You requested a future delivery for your {brand} order. Please tell us your preferred day (today to 3 days ahead, except Sunday) and slot (morning/afternoon/evening). Reply STOP to opt out.",
    hinglish:
      "Namaste! Aapne apne {brand} order ke liye future delivery maangi thi. Kripya apna pasandida din (aaj se 3 din ke andar, Sunday chhodkar) aur slot (subah/dopahar/shaam) batayein. Messages band karne ke liye STOP likhein.",
    hi: "नमस्ते! आपने अपने {brand} ऑर्डर के लिए आगे की डिलीवरी का अनुरोध किया था। कृपया पसंदीदा दिन (आज से 3 दिन के भीतर, रविवार छोड़कर) और समय (सुबह/दोपहर/शाम) बताएं। संदेश बंद करने के लिए STOP लिखें।",
    ta: "வணக்கம்! உங்கள் {brand} ஆர்டருக்குப் பின்னர் டெலிவரி செய்யக் கோரியிருந்தீர்கள். விருப்பமான நாள் (இன்று முதல் 3 நாட்களுக்குள், ஞாயிறு தவிர) மற்றும் நேரம் (காலை/மதியம்/மாலை) தெரிவிக்கவும். நிறுத்த STOP என அனுப்புங்கள்.",
  },

  ask_options_CUSTOMER_NOT_REACHABLE: {
    en: "What would you like to do with your {brand} order? You can schedule a re-attempt (day and morning/afternoon/evening), update your address, or return the order.",
    hinglish:
      "Aap apne {brand} order ke liye kya karna chahenge? Aap re-attempt schedule kar sakte hain (din aur subah/dopahar/shaam), address update kar sakte hain, ya order return kar sakte hain.",
    hi: "आप अपने {brand} ऑर्डर के लिए क्या करना चाहेंगे? आप दोबारा डिलीवरी शेड्यूल कर सकते हैं (दिन और सुबह/दोपहर/शाम), पता अपडेट कर सकते हैं, या ऑर्डर वापस कर सकते हैं।",
    ta: "உங்கள் {brand} ஆர்டருக்கு என்ன செய்ய விரும்புகிறீர்கள்? மறு முயற்சி (நாள் மற்றும் காலை/மதியம்/மாலை), முகவரி மாற்றம், அல்லது ஆர்டரைத் திருப்பி அனுப்பலாம்.",
  },
  ask_options_ADDRESS_ISSUE: {
    en: "What would you like to do with your {brand} order? Please share your updated address (house/flat no., landmark, 6-digit pincode) or let us know if you want to return the order.",
    hinglish:
      "Aap apne {brand} order ke liye kya karna chahenge? Naya address (house/flat no., landmark, 6-digit pincode) bhejein ya batayein agar return karna hai.",
    hi: "आप अपने {brand} ऑर्डर के लिए क्या करना चाहेंगे? नया पता (मकान/फ्लैट नंबर, लैंडमार्क, 6 अंकों का पिनकोड) भेजें या ऑर्डर वापस करने के लिए बताएं।",
    ta: "உங்கள் {brand} ஆர்டருக்கு என்ன செய்ய விரும்புகிறீர்கள்? புதிய முகவரி (வீடு/பிளாட் எண், அடையாளம், 6 இலக்க பின்கோடு) அனுப்பவும் அல்லது திருப்பி அனுப்பத் தெரிவிக்கவும்.",
  },
  ask_options_COD_NOT_READY: {
    en: "What would you like to do with your {brand} COD order? You can switch to online payment (prepaid), schedule a re-attempt, or return the order.",
    hinglish:
      "Aap apne {brand} COD order ke liye kya karna chahenge? Aap online payment par switch kar sakte hain, re-attempt schedule kar sakte hain, ya order return kar sakte hain.",
    hi: "आप अपने {brand} COD ऑर्डर के लिए क्या करना चाहेंगे? आप ऑनलाइन भुगतान चुन सकते हैं, दोबारा डिलीवरी शेड्यूल कर सकते हैं, या ऑर्डर वापस कर सकते हैं।",
    ta: "உங்கள் {brand} COD ஆர்டருக்கு என்ன செய்ய விரும்புகிறீர்கள்? ஆன்லைன் கட்டணத்திற்கு மாறலாம், மறு முயற்சி செய்யலாம், அல்லது திருப்பி அனுப்பலாம்.",
  },
  ask_options_CUSTOMER_REFUSED: {
    en: "What would you like to do with your {brand} order? You can schedule a re-attempt (day and morning/afternoon/evening) or confirm returning the order.",
    hinglish:
      "Aap apne {brand} order ke liye kya karna chahenge? Aap re-attempt schedule kar sakte hain (din aur subah/dopahar/shaam) ya order return confirm kar sakte hain.",
    hi: "आप अपने {brand} ऑर्डर के लिए क्या करना चाहेंगे? आप दोबारा डिलीवरी शेड्यूल कर सकते हैं (दिन और सुबह/दोपहर/शाम) या ऑर्डर वापसी की पुष्टि कर सकते हैं।",
    ta: "உங்கள் {brand} ஆர்டருக்கு என்ன செய்ய விரும்புகிறீர்கள்? மறு முயற்சி (நாள் மற்றும் காலை/மதியம்/மாலை) செய்யலாம் அல்லது ஆர்டர் திருப்பி அனுப்புவதை உறுதிப்படுத்தலாம்.",
  },
  ask_options_FUTURE_DELIVERY_REQUESTED: {
    en: "What would you like to do with your {brand} order? Please share your preferred day and slot (morning/afternoon/evening), or let us know if you want to return it.",
    hinglish:
      "Aap apne {brand} order ke liye kya karna chahenge? Pasandida din aur slot (subah/dopahar/shaam) batayein, ya return ke liye batayein.",
    hi: "आप अपने {brand} ऑर्डर के लिए क्या करना चाहेंगे? पसंदीदा दिन और समय (सुबह/दोपहर/शाम) बताएं, या वापस करने के लिए बताएं।",
    ta: "உங்கள் {brand} ஆர்டருக்கு என்ன செய்ய விரும்புகிறீர்கள்? விருப்பமான நாள் மற்றும் நேரம் (காலை/மதியம்/மாலை) தெரிவிக்கவும் அல்லது திருப்பி அனுப்பத் தெரிவிக்கவும்.",
  },

  ask_slot: {
    en: "Which time slot works best for {date}: morning, afternoon, or evening?",
    hinglish: "{date} ke liye kaunsa slot theek rahega: subah, dopahar, ya shaam?",
    hi: "{date} के लिए कौन सा समय ठीक रहेगा: सुबह, दोपहर, या शाम?",
    ta: "{date} அன்று எந்த நேரம் வசதியாக இருக்கும்: காலை, மதியம், அல்லது மாலை?",
  },
  ask_line1: {
    en: "Please share your house/flat/plot number and street name.",
    hinglish: "Kripya apna house/flat/plot number aur street ka naam batayein.",
    hi: "कृपया अपना मकान/फ्लैट/प्लॉट नंबर और गली का नाम बताएं।",
    ta: "தயவுசெய்து உங்கள் வீடு/பிளாட்/மனை எண் மற்றும் தெருவின் பெயரை அனுப்பவும்.",
  },
  ask_landmark: {
    en: "Please share a nearby landmark so the courier can find your address easily.",
    hinglish: "Kripya aas-paas ka ek landmark batayein taaki courier aasani se pahunch sake.",
    hi: "कृपया पास का कोई लैंडमार्क बताएं ताकि कूरियर आसानी से पहुँच सके।",
    ta: "கூரியர் எளிதில் கண்டறிய அருகிலுள்ள ஒரு அடையாளத்தைத் (landmark) தெரிவிக்கவும்.",
  },
  ask_pincode: {
    en: "Please share your 6-digit delivery pincode.",
    hinglish: "Kripya apna 6-digit delivery pincode batayein.",
    hi: "कृपया अपना 6 अंकों का डिलीवरी पिनकोड बताएं।",
    ta: "தயவுசெய்து உங்கள் 6 இலக்க டெலிவரி பின்கோடை அனுப்பவும்.",
  },
  address_retry: {
    en: "That address looked a bit mixed up. Please send your house/flat number, landmark, and 6-digit pincode in one short message.",
    hinglish:
      "Address thoda uljha hua laga. Kripya apna house/flat number, landmark aur 6-digit pincode ek chhote message mein bhejein.",
    hi: "पता थोड़ा अस्पष्ट लगा। कृपया अपना मकान/फ्लैट नंबर, लैंडमार्क और 6 अंकों का पिनकोड एक छोटे संदेश में भेजें।",
    ta: "முகவரி சற்று குழப்பமாக உள்ளது. உங்கள் வீடு/பிளாட் எண், அடையாளம் மற்றும் 6 இலக்க பின்கோடை ஒரே சிறிய செய்தியில் அனுப்பவும்.",
  },
  invalid_pincode: {
    en: "That pincode ({pincode}) does not look like a valid 6-digit pincode. Please send a valid 6-digit pincode.",
    hinglish:
      "Yeh pincode ({pincode}) sahi 6-digit pincode nahi lag raha. Kripya sahi 6-digit pincode bhejein.",
    hi: "यह पिनकोड ({pincode}) सही 6 अंकों का नहीं है। कृपया सही 6 अंकों का पिनकोड भेजें।",
    ta: "இந்த பின்கோடு ({pincode}) சரியான 6 இலக்க எண்ணாக இல்லை. சரியான 6 இலக்க பின்கோடை அனுப்பவும்.",
  },
  unserviceable_pincode: {
    en: "Sorry, we do not currently deliver to pincode {pincode}. Please share another serviceable 6-digit pincode or let us know if you prefer to return the order.",
    hinglish:
      "Maaf kijiye, pincode {pincode} par abhi delivery available nahi hai. Kripya koi aur serviceable 6-digit pincode bhejein ya return ke liye batayein.",
    hi: "क्षमा करें, पिनकोड {pincode} पर अभी डिलीवरी उपलब्ध नहीं है। कृपया कोई अन्य 6 अंकों का पिनकोड भेजें या ऑर्डर वापस करने के लिए बताएं।",
    ta: "மன்னிக்கவும், {pincode} பின்கோடிற்கு தற்போது டெலிவரி சேவை இல்லை. வேறு 6 இலக்க பின்கோடை அனுப்பவும் அல்லது ஆர்டரைத் திருப்பி அனுப்பத் தெரிவிக்கவும்.",
  },
  invalid_date: {
    en: "We can only schedule deliveries from today up to 3 days ahead (excluding Sundays). Would {date} ({slot}) work for you?",
    hinglish:
      "Hum sirf aaj se 3 din ke andar (Sunday chhodkar) delivery schedule kar sakte hain. Kya {date} ({slot}) aapke liye theek rahega?",
    hi: "हम केवल आज से 3 दिन के भीतर (रविवार छोड़कर) डिलीवरी शेड्यूल कर सकते हैं। क्या {date} ({slot}) आपके लिए ठीक रहेगा?",
    ta: "இன்று முதல் 3 நாட்களுக்குள் (ஞாயிறு தவிர) மட்டுமே டெலிவரி அமைக்க முடியும். {date} ({slot}) உங்களுக்கு வசதியாக இருக்குமா?",
  },

  confirm_reattempt: {
    en: "Please confirm: re-attempt your {brand} order on {date} ({slot}). Reply Yes to confirm or No to change.",
    hinglish:
      "Confirm karein: aapka {brand} order {date} ({slot}) ko deliver kiya jaaye? Confirm karne ke liye Haan ya badalne ke liye Nahi likhein.",
    hi: "कृपया पुष्टि करें: आपका {brand} ऑर्डर {date} ({slot}) को फिर से भेजा जाए? पुष्टि के लिए हाँ या बदलने के लिए नहीं लिखें।",
    ta: "உறுதிப்படுத்தவும்: உங்கள் {brand} ஆர்டர் {date} ({slot}) அன்று மீண்டும் டெலிவரி செய்யப்படட்டுமா? உறுதிப்படுத்த ஆம் அல்லது மாற்ற இல்லை என அனுப்பவும்.",
  },
  done_reattempt: {
    en: "Done! Your {brand} re-attempt is scheduled for {date} ({slot}).",
    hinglish: "Ho gaya! Aapka {brand} re-attempt {date} ({slot}) ke liye schedule ho gaya hai.",
    hi: "हो गया! आपका {brand} ऑर्डर {date} ({slot}) के लिए फिर से शेड्यूल हो गया है।",
    ta: "முடிந்தது! உங்கள் {brand} ஆர்டர் {date} ({slot}) அன்று மறு முயற்சிக்குப் பதிவு செய்யப்பட்டது.",
  },

  confirm_address: {
    en: "Please confirm your updated address for {brand}: {line1}, near {landmark}, {pincode}. Reply Yes to confirm or No to change.",
    hinglish:
      "Apna naya address confirm karein ({brand}): {line1}, {landmark} ke paas, {pincode}. Confirm karne ke liye Haan ya badalne ke liye Nahi likhein.",
    hi: "कृपया अपना नया पता पुष्टि करें ({brand}): {line1}, {landmark} के पास, {pincode}। पुष्टि के लिए हाँ या बदलने के लिए नहीं लिखें।",
    ta: "உங்கள் புதிய முகவரியை உறுதிப்படுத்தவும் ({brand}): {line1}, {landmark} அருகில், {pincode}. உறுதிப்படுத்த ஆம் அல்லது மாற்ற இல்லை என அனுப்பவும்.",
  },
  confirm_address_and_reattempt: {
    en: "Please confirm: update your {brand} delivery address to {line1}, near {landmark}, {pincode}, and re-attempt on {date} ({slot}). Reply Yes to confirm or No to change.",
    hinglish:
      "Confirm karein: aapka {brand} delivery address {line1}, {landmark} ke paas, {pincode} par update kiya jaaye aur re-attempt {date} ({slot}) ko ho? Haan ya Nahi likhein.",
    hi: "कृपया पुष्टि करें: आपका {brand} डिलीवरी पता {line1}, {landmark} के पास, {pincode} पर अपडेट किया जाए और दोबारा डिलीवरी {date} ({slot}) को हो? हाँ या नहीं लिखें।",
    ta: "உறுதிப்படுத்தவும்: உங்கள் {brand} டெலிவரி முகவரி {line1}, {landmark} அருகில், {pincode} என மாற்றி, {date} ({slot}) அன்று மறு முயற்சி செய்யலாமா? ஆம் அல்லது இல்லை என அனுப்பவும்.",
  },
  done_address: {
    en: "Done! Your delivery address has been updated to {line1}, near {landmark}, {pincode}.",
    hinglish:
      "Ho gaya! Aapka delivery address update ho gaya hai: {line1}, {landmark} ke paas, {pincode}.",
    hi: "हो गया! आपका डिलीवरी पता अपडेट हो गया है: {line1}, {landmark} के पास, {pincode}।",
    ta: "முடிந்தது! உங்கள் டெலிவரி முகவரி {line1}, {landmark} அருகில், {pincode} என மாற்றப்பட்டது.",
  },

  confirm_prepaid: {
    en: "Please confirm: switch your {brand} order to online payment (prepaid)? Reply Yes to confirm or No to cancel.",
    hinglish:
      "Confirm karein: kya aapka {brand} order online payment (prepaid) par switch kar diya jaaye? Haan ya Nahi likhein.",
    hi: "कृपया पुष्टि करें: क्या आपका {brand} ऑर्डर ऑनलाइन भुगतान (prepaid) पर बदल दिया जाए? हाँ या नहीं लिखें।",
    ta: "உறுதிப்படுத்தவும்: உங்கள் {brand} ஆர்டரை ஆன்லைன் கட்டணத்திற்கு (prepaid) மாற்றலாமா? ஆம் அல்லது இல்லை என அனுப்பவும்.",
  },
  done_prepaid: {
    en: "Done! Your {brand} order is switched to prepaid. Pay here: {paymentLink}",
    hinglish:
      "Ho gaya! Aapka {brand} order prepaid par switch ho gaya hai. Yahan pay karein: {paymentLink}",
    hi: "हो गया! आपका {brand} ऑर्डर प्रीपेड पर बदल दिया गया है। यहाँ भुगतान करें: {paymentLink}",
    ta: "முடிந்தது! உங்கள் {brand} ஆர்டர் ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது. இங்கே செலுத்தவும்: {paymentLink}",
  },

  confirm_return: {
    en: "Please confirm: return your {brand} order to the sender? Reply Yes to confirm or No to keep it.",
    hinglish:
      "Confirm karein: kya aapka {brand} order wapas (return) bhej diya jaaye? Confirm karne ke liye Haan ya Nahi likhein.",
    hi: "कृपया पुष्टि करें: क्या आपका {brand} ऑर्डर वापस भेज दिया जाए? पुष्टि के लिए हाँ या नहीं लिखें।",
    ta: "உறுதிப்படுத்தவும்: உங்கள் {brand} ஆர்டரைத் திருப்பி அனுப்பலாமா? உறுதிப்படுத்த ஆம் அல்லது இல்லை என அனுப்பவும்.",
  },
  done_return: {
    en: "Done. Your {brand} order has been marked for return.",
    hinglish: "Ho gaya. Aapka {brand} order return ke liye mark kar diya gaya hai.",
    hi: "हो गया। आपका {brand} ऑर्डर वापसी के लिए दर्ज कर लिया गया है।",
    ta: "முடிந்தது. உங்கள் {brand} ஆர்டர் திருப்பி அனுப்புவதற்காகப் பதிவாகியுள்ளது.",
  },

  no_promise: {
    en: "We are unable to alter the order price or terms. Would you like to schedule a re-attempt or return the order?",
    hinglish:
      "Hum order ki keemat ya sharton mein badlaav nahi kar sakte. Kya aap re-attempt schedule karna chahenge ya order return karein?",
    hi: "हम ऑर्डर की कीमत या शर्तों में बदलाव नहीं कर सकते। क्या आप दोबारा डिलीवरी शेड्यूल करना चाहेंगे या ऑर्डर वापस करें?",
    ta: "ஆர்டரின் விலை அல்லது விதிமுறைகளை மாற்ற எங்களால் இயலாது. மறு முயற்சி செய்ய விரும்புகிறீர்களா அல்லது ஆர்டரைத் திருப்பி அனுப்பலாமா?",
  },
  off_topic_redirect: {
    en: "I can only help with your {brand} delivery. Would you like to schedule a re-attempt, update your address, pay online, or return the order?",
    hinglish:
      "Hum sirf aapke {brand} order ki delivery mein madad kar sakte hain. Kya aap re-attempt, address update, online payment, ya return chahte hain?",
    hi: "हम केवल आपके {brand} ऑर्डर की डिलीवरी में मदद कर सकते हैं। क्या आप दोबारा डिलीवरी, पता अपडेट, ऑनलाइन भुगतान, या वापसी चाहते हैं?",
    ta: "உங்கள் {brand} டெலிவரி குறித்து மட்டுமே எங்களால் உதவ முடியும். மறு முயற்சி, முகவரி மாற்றம், ஆன்லைன் கட்டணம், அல்லது திருப்பி அனுப்புதல் இவற்றில் எது வேண்டும்?",
  },
  close_politely: {
    en: "Thank you for your time. I am closing this chat now. If you still need help with your {brand} order, please contact our support desk at {opsContact}.",
    hinglish:
      "Aapke samay ke liye dhanyavaad. Hum yeh chat abhi band kar rahe hain. Agar aapko {brand} order mein madad chahiye toh {opsContact} par sampark karein.",
    hi: "आपके समय के लिए धन्यवाद। हम यह चैट अभी बंद कर रहे हैं। यदि आपको अपने {brand} ऑर्डर में सहायता चाहिए, तो कृपया {opsContact} पर संपर्क करें।",
    ta: "உங்கள் நேரத்திற்கு நன்றி. இந்த உரையாடலை இப்போது முடிக்கிறேன். உங்கள் {brand} ஆர்டருக்கு உதவி தேவைப்பட்டால் {opsContact} மூலம் தொடர்பு கொள்ளவும்.",
  },
  opt_out_confirm: {
    en: "You have been opted out and will not receive any more messages from us.",
    hinglish:
      "Aapko opt-out kar diya gaya hai. Aapko hamari taraf se ab koi message nahi bheja jayega.",
    hi: "आपको ऑप्ट-आउट कर दिया गया है। आपको हमारी ओर से अब कोई संदेश नहीं भेजा जाएगा।",
    ta: "நீங்கள் opt-out செய்யப்பட்டீர்கள். எங்களிடமிருந்து இனி எந்தச் செய்தியும் அனுப்பப்படாது.",
  },
  reminder: {
    en: "Just checking in on your {brand} delivery—please reply with your preferred delivery slot, updated address, or return preference, or reply STOP to opt out.",
    hinglish:
      "Aapke {brand} order ke liye reminder—kripya apna delivery slot, naya address, ya return batayein, ya opt-out ke liye STOP likhein.",
    hi: "आपके {brand} ऑर्डर के लिए रिमाइंडर—कृपया पसंदीदा डिलीवरी समय, नया पता, या वापसी बताएं, या बंद करने के लिए STOP लिखें।",
    ta: "உங்கள் {brand} ஆர்டருக்கான நினைவூட்டல்—விருப்பமான நேரம், புதிய முகவரி அல்லது திருப்பி அனுப்பத் தெரிவிக்கவும், அல்லது நிறுத்த STOP என அனுப்புங்கள்.",
  },
  handoff_to_ops: {
    en: "I am connecting you with our delivery support team ({opsContact}) who will assist you shortly.",
    hinglish:
      "Hum aapko hamari delivery support team ({opsContact}) se jod rahe hain, woh jaldi aapse sampark karenge.",
    hi: "हम आपको हमारी डिलीवरी सहायता टीम ({opsContact}) से जोड़ रहे हैं, वे जल्द ही आपसे संपर्क करेंगे।",
    ta: "உங்களை எங்கள் டெலிவரி உதவி குழுவுடன் ({opsContact}) இணைக்கிறேன், அவர்கள் விரைவில் உங்களைத் தொடர்பு கொள்வார்கள்.",
  },
  request_saved: {
    en: "Your request is saved; we will confirm shortly.",
    hinglish: "Aapka request save ho gaya hai; hum jaldi confirm karenge.",
    hi: "आपका अनुरोध सहेज लिया गया है; हम जल्द ही पुष्टि करेंगे।",
    ta: "உங்கள் கோரிக்கை சேமிக்கப்பட்டது; விரைவில் உறுதிப்படுத்துவோம்.",
  },
  all_set: {
    en: "You're all set! Your {brand} order update is already confirmed.",
    hinglish:
      "Sab set hai! Aapka {brand} order update pehle hi confirm ho chuka hai.",
    hi: "सब तैयार है! आपके {brand} ऑर्डर का अपडेट पहले ही कन्फर्म हो चुका है।",
    ta: "எல்லாம் தயார்! உங்கள் {brand} ஆர்டர் விவரம் ஏற்கனவே உறுதிப்படுத்தப்பட்டுவிட்டது.",
  },
  booking_status: {
    en: "Your {brand} order update is confirmed. Reply here if you need to change anything.",
    hinglish:
      "Aapka {brand} order update confirm ho chuka hai. Agar kuch badalna ho toh yahan reply karein.",
    hi: "आपके {brand} ऑर्डर का अपडेट कन्फर्म हो चुका है। यदि कुछ बदलना हो तो यहाँ लिखें।",
    ta: "உங்கள் {brand} ஆர்டர் விவரம் உறுதிப்படுத்தப்பட்டுள்ளது. மாற்றம் தேவைப்பட்டால் இங்கே பதில் அனுப்பவும்.",
  },
  booking_status_reattempt: {
    en: "Your {brand} re-attempt is scheduled for {date} ({slot}). Reply here if you need to change anything.",
    hinglish:
      "Aapka {brand} re-attempt {date} ({slot}) ke liye schedule hai. Agar kuch badalna ho toh yahan reply karein.",
    hi: "आपका {brand} ऑर्डर {date} ({slot}) के लिए शेड्यूल है। यदि कुछ बदलना हो तो यहाँ लिखें।",
    ta: "உங்கள் {brand} மறு முயற்சி {date} ({slot}) அன்று பதிவு செய்யப்பட்டுள்ளது. மாற்றம் தேவைப்பட்டால் இங்கே பதில் அனுப்பவும்.",
  },
  booking_status_address: {
    en: "Your {brand} delivery address is updated to {line1}, near {landmark}, {pincode}. Reply here if you need to change anything.",
    hinglish:
      "Aapka {brand} delivery address {line1}, {landmark} ke paas, {pincode} par update ho chuka hai. Agar kuch badalna ho toh yahan reply karein.",
    hi: "आपका {brand} डिलीवरी पता {line1}, {landmark} के पास, {pincode} पर अपडेट हो चुका है। यदि कुछ बदलना हो तो यहाँ लिखें।",
    ta: "உங்கள் {brand} டெலிவரி முகவரி {line1}, {landmark} அருகில், {pincode} என மாற்றப்பட்டுள்ளது. மாற்றம் தேவைப்பட்டால் இங்கே பதில் அனுப்பவும்.",
  },
  booking_status_prepaid: {
    en: "Your {brand} order is switched to online payment (prepaid). Reply here if you need to change anything.",
    hinglish:
      "Aapka {brand} order prepaid par switch ho chuka hai. Agar kuch badalna ho toh yahan reply karein.",
    hi: "आपका {brand} ऑर्डर प्रीपेड पर बदल दिया गया है। यदि कुछ बदलना हो तो यहाँ लिखें।",
    ta: "உங்கள் {brand} ஆர்டர் ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டுள்ளது. மாற்றம் தேவைப்பட்டால் இங்கே பதில் அனுப்பவும்.",
  },
  booking_status_rto: {
    en: "Your {brand} order is marked for return. Reply here if you need to change anything.",
    hinglish:
      "Aapka {brand} order return ke liye mark ho chuka hai. Agar kuch badalna ho toh yahan reply karein.",
    hi: "आपका {brand} ऑर्डर वापसी के लिए दर्ज हो चुका है। यदि कुछ बदलना हो तो यहाँ लिखें।",
    ta: "உங்கள் {brand} ஆர்டர் திருப்பி அனுப்புவதற்காகப் பதிவாகியுள்ளது. மாற்றம் தேவைப்பட்டால் இங்கே பதில் அனுப்பவும்.",
  },
  outcome_not_available: {
    en: "That option is not available for {brand} via chat. Please choose from: {allowedOptions}.",
    hinglish:
      "Yeh option {brand} ke liye chat par available nahi hai. Kripya inmein se chunein: {allowedOptions}.",
    hi: "यह विकल्प {brand} के लिए चैट पर उपलब्ध नहीं है। कृपया इनमें से चुनें: {allowedOptions}।",
    ta: "{brand} ஆர்டருக்கு இந்த விருப்பம் அரட்டையில் கிடைக்காது. தயவுசெய்து இவற்றில் ஒன்றைத் தேர்ந்தெடுக்கவும்: {allowedOptions}.",
  },
  not_ordered_check: {
    en: "Could someone in your family have ordered this {brand} parcel? Would you like to schedule a re-attempt, or shall we return it?",
    hinglish:
      "Kya aapke parivaar mein kisi ne yeh {brand} order mangwaya ho? Kya aap re-attempt chahenge, ya hum ise return mark kar dein?",
    hi: "क्या आपके परिवार में किसी ने यह {brand} ऑर्डर मँगवाया हो? क्या आप दोबारा डिलीवरी चाहेंगे, या हम इसे वापस कर दें?",
    ta: "உங்கள் குடும்பத்தில் யாரேனும் இந்த {brand} ஆர்டரைச் செய்திருக்கலாமா? மறு முயற்சி வேண்டுமா, அல்லது திருப்பி அனுப்பலாமா?",
  },
  unclear: {
    en: "Sorry, I did not catch that. Please let me know if you want a re-attempt (day and morning/afternoon/evening), an address update, online payment, or a return.",
    hinglish:
      "Maaf kijiye, hum samajh nahi paaye. Kripya batayein ki aapko re-attempt (din aur subah/dopahar/shaam), address update, online payment, ya return chahiye?",
    hi: "क्षमा करें, हम समझ नहीं पाए। कृपया बताएं कि आपको दोबारा डिलीवरी (दिन और सुबह/दोपहर/शाम), पता अपडेट, ऑनलाइन भुगतान, या वापसी चाहिए?",
    ta: "மன்னிக்கவும், எனக்குப் புரியவில்லை. மறு முயற்சி (நாள் மற்றும் காலை/மதியம்/மாலை), முகவரி மாற்றம், ஆன்லைன் கட்டணம், அல்லது திருப்பி அனுப்புதல் எது வேண்டும் எனத் தெரிவிக்கவும்.",
  },
  too_late: {
    en: "Thank you for replying. This {brand} order can no longer be changed here. For any help, please contact {opsContact}.",
    hinglish:
      "Reply karne ke liye dhanyavaad. Ab is {brand} order mein yahan se badlaav nahi ho sakta. Sahayata ke liye kripya {opsContact} par sampark karein.",
    hi: "उत्तर देने के लिए धन्यवाद। अब इस {brand} ऑर्डर में यहाँ से बदलाव नहीं किया जा सकता। सहायता के लिए कृपया {opsContact} पर संपर्क करें।",
    ta: "பதிலளித்ததற்கு நன்றி. இந்த {brand} ஆர்டரை இனி இங்கிருந்து மாற்ற முடியாது. உதவிக்கு தயவுசெய்து {opsContact} வழியாக தொடர்பு கொள்ளவும்.",
  },
};

const SLOT_LABELS: Record<"morning" | "afternoon" | "evening", Record<Language, string>> = {
  morning: { en: "morning", hinglish: "subah", hi: "सुबह", ta: "காலை" },
  afternoon: { en: "afternoon", hinglish: "dopahar", hi: "दोपहर", ta: "மதியம்" },
  evening: { en: "evening", hinglish: "shaam", hi: "शाम", ta: "மாலை" },
};

export function formatSlot(
  slot: "morning" | "afternoon" | "evening",
  language: Language,
): string {
  return SLOT_LABELS[slot][language];
}

export function getOpeningTemplateKey(reasonCode: string): TemplateKey {
  switch (reasonCode) {
    case "ADDRESS_ISSUE":
      return "opening_ADDRESS_ISSUE";
    case "COD_NOT_READY":
      return "opening_COD_NOT_READY";
    case "CUSTOMER_REFUSED":
      return "opening_CUSTOMER_REFUSED";
    case "FUTURE_DELIVERY_REQUESTED":
      return "opening_FUTURE_DELIVERY_REQUESTED";
    default:
      return "opening_CUSTOMER_NOT_REACHABLE";
  }
}

export function getOptionsTemplateKey(reasonCode: string): TemplateKey {
  switch (reasonCode) {
    case "ADDRESS_ISSUE":
      return "ask_options_ADDRESS_ISSUE";
    case "COD_NOT_READY":
      return "ask_options_COD_NOT_READY";
    case "CUSTOMER_REFUSED":
      return "ask_options_CUSTOMER_REFUSED";
    case "FUTURE_DELIVERY_REQUESTED":
      return "ask_options_FUTURE_DELIVERY_REQUESTED";
    default:
      return "ask_options_CUSTOMER_NOT_REACHABLE";
  }
}

const WEEKDAYS: Record<Language, string[]> = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  hinglish: [
    "Ravivaar",
    "Somvaar",
    "Mangalvaar",
    "Budhvaar",
    "Guruvaar",
    "Shukravaar",
    "Shanivaar",
  ],
  hi: ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"],
  ta: ["ஞாயிறு", "திங்கள்", "செவ்வாய்", "புதன்", "வியாழன்", "வெள்ளி", "சனி"],
};

const MONTHS: Record<Language, string[]> = {
  en: [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ],
  hinglish: [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ],
  hi: [
    "जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून",
    "जुलाई", "अगस्त", "सितंबर", "अक्तूबर", "नवंबर", "दिसंबर",
  ],
  ta: [
    "ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்",
    "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்",
  ],
};

const PREPAID_NO_LINK_FALLBACK: Record<Language, string> = {
  en: "Done! Your {brand} order is switched to prepaid. Our courier system will send your payment link shortly.",
  hinglish:
    "Ho gaya! Aapka {brand} order prepaid par switch ho gaya hai. Aapko jaldi hi payment link mil jayega.",
  hi: "हो गया! आपका {brand} ऑर्डर प्रीपेड पर बदल दिया गया है। आपको जल्द ही भुगतान लिंक मिल जाएगा।",
  ta: "முடிந்தது! உங்கள் {brand} ஆர்டர் ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது. கட்டண இணைப்பு விரைவில் அனுப்பப்படும்.",
};

export function formatDate(date: string | Date, language: Language): string {
  let d: Date;
  if (date instanceof Date) {
    const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
    d = new Date(istMs);
  } else {
    const match = date.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) {
      return date;
    }
    d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  }

  const weekday = WEEKDAYS[language][d.getUTCDay()] ?? "";
  const dayNum = d.getUTCDate();
  const month = MONTHS[language][d.getUTCMonth()] ?? "";
  return `${weekday}, ${dayNum} ${month}`;
}

export function renderTemplate(
  key: TemplateKey,
  language: Language,
  vars: TemplateVars = {},
): string {
  let text =
    key === "done_prepaid" && !vars.paymentLink?.trim()
      ? PREPAID_NO_LINK_FALLBACK[language]
      : TEMPLATES[key][language];

  const formattedDate =
    vars.date !== undefined ? formatDate(vars.date, language) : "";

  const replacements: Record<string, string> = {
    brand: vars.brand ?? "Dellivery",
    date: formattedDate,
    slot: vars.slot ?? "",
    line1: vars.line1 ?? "",
    landmark: vars.landmark ?? "",
    pincode: vars.pincode ?? "",
    opsContact: vars.opsContact ?? BRAND_CONFIGS.default.supportContact,
    paymentLink: vars.paymentLink?.trim() ?? "",
    allowedOptions: vars.allowedOptions ?? "",
  };

  for (const [k, v] of Object.entries(replacements)) {
    text = text.replaceAll(`{${k}}`, v);
  }
  return text;
}

const OUTCOME_LABELS: Record<BrandOutcome, Record<Language, string>> = {
  reattempt: {
    en: "schedule a re-attempt (day and morning/afternoon/evening)",
    hinglish: "re-attempt schedule karein (din aur subah/dopahar/shaam)",
    hi: "दोबारा डिलीवरी शेड्यूल करें (दिन और सुबह/दोपहर/शाम)",
    ta: "மறு முயற்சி (நாள் மற்றும் காலை/மதியம்/மாலை)",
  },
  address: {
    en: "update your delivery address",
    hinglish: "delivery address update karein",
    hi: "डिलीवरी पता अपडेट करें",
    ta: "டெலிவரி முகவரியை மாற்றவும்",
  },
  prepaid: {
    en: "pay online (prepaid)",
    hinglish: "online payment (prepaid)",
    hi: "ऑनलाइन भुगतान (प्रीपेड)",
    ta: "ஆன்லைன் கட்டணம் (ப்ரீபெய்ட்)",
  },
  rto: {
    en: "return the order",
    hinglish: "order return karein",
    hi: "ऑर्डर वापस करें",
    ta: "ஆர்டரைத் திருப்பி அனுப்பவும்",
  },
};

export function formatAllowedOptions(
  allowedOutcomes: readonly BrandOutcome[],
  language: Language,
): string {
  const unique = Array.from(new Set(allowedOutcomes));
  const labels = unique.map((o) => OUTCOME_LABELS[o][language]);
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  const joiner =
    language === "en"
      ? " or "
      : language === "hinglish"
        ? " ya "
        : language === "hi"
          ? " या "
          : " அல்லது ";
  return `${labels.slice(0, -1).join(", ")}${joiner}${labels[labels.length - 1]}`;
}

export function renderOpeningMessage(
  reasonCode: string,
  language: Language,
  brand: string,
  allowedOutcomes: readonly BrandOutcome[],
): string {
  const allowedSet = new Set(allowedOutcomes);
  const allFour =
    allowedSet.has("reattempt") &&
    allowedSet.has("address") &&
    allowedSet.has("prepaid") &&
    allowedSet.has("rto");

  if (allFour) {
    return renderTemplate(getOpeningTemplateKey(reasonCode), language, {
      brand,
    });
  }

  // Filter options relevant to the reason code to only what the brand allows
  let relevant: BrandOutcome[];
  switch (reasonCode) {
    case "ADDRESS_ISSUE":
      relevant = (["address", "reattempt", "rto"] as BrandOutcome[]).filter((o) =>
        allowedSet.has(o),
      );
      break;
    case "COD_NOT_READY":
      relevant = (["prepaid", "reattempt", "rto"] as BrandOutcome[]).filter((o) =>
        allowedSet.has(o),
      );
      break;
    case "CUSTOMER_REFUSED":
      relevant = (["reattempt", "rto"] as BrandOutcome[]).filter((o) =>
        allowedSet.has(o),
      );
      break;
    case "FUTURE_DELIVERY_REQUESTED":
      relevant = (["reattempt", "rto"] as BrandOutcome[]).filter((o) =>
        allowedSet.has(o),
      );
      break;
    default:
      relevant = (["reattempt", "address", "rto"] as BrandOutcome[]).filter((o) =>
        allowedSet.has(o),
      );
      break;
  }

  if (relevant.length === 0) {
    relevant = [...allowedOutcomes];
  }
  const optionsText = formatAllowedOptions(relevant, language);

  const prefix: Record<Language, string> = {
    en: `Hi! Your ${brand} order could not be delivered. You can ${optionsText}. Reply STOP to opt out.`,
    hinglish: `Namaste! Aapka ${brand} order deliver nahi ho paaya. Aap ${optionsText} chunte hain. Messages band karne ke liye STOP likhein.`,
    hi: `नमस्ते! आपका ${brand} ऑर्डर डिलीवर नहीं हो पाया। आप ${optionsText} चुन सकते हैं। संदेश बंद करने के लिए STOP लिखें।`,
    ta: `வணக்கம்! உங்கள் ${brand} ஆர்டர் டெலிவரி செய்யப்படவில்லை. நீங்கள் ${optionsText} தேர்வு செய்யலாம். நிறுத்த STOP என அனுப்புங்கள்.`,
  };

  return prefix[language];
}
