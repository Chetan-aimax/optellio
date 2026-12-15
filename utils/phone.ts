export const normalizePhoneDigits = (value: string) => String(value || "").replace(/\D/g, "");

export const PHONE_COUNTRY_CODES = [
  { code: "91", label: "+91 India" },
  { code: "1", label: "+1 United States/Canada" },
  { code: "44", label: "+44 United Kingdom" },
  { code: "971", label: "+971 United Arab Emirates" },
  { code: "61", label: "+61 Australia" },
  { code: "93", label: "+93 Afghanistan" },
  { code: "355", label: "+355 Albania" },
  { code: "213", label: "+213 Algeria" },
  { code: "376", label: "+376 Andorra" },
  { code: "244", label: "+244 Angola" },
  { code: "54", label: "+54 Argentina" },
  { code: "374", label: "+374 Armenia" },
  { code: "43", label: "+43 Austria" },
  { code: "994", label: "+994 Azerbaijan" },
  { code: "973", label: "+973 Bahrain" },
  { code: "880", label: "+880 Bangladesh" },
  { code: "375", label: "+375 Belarus" },
  { code: "32", label: "+32 Belgium" },
  { code: "501", label: "+501 Belize" },
  { code: "229", label: "+229 Benin" },
  { code: "975", label: "+975 Bhutan" },
  { code: "591", label: "+591 Bolivia" },
  { code: "387", label: "+387 Bosnia and Herzegovina" },
  { code: "267", label: "+267 Botswana" },
  { code: "55", label: "+55 Brazil" },
  { code: "673", label: "+673 Brunei" },
  { code: "359", label: "+359 Bulgaria" },
  { code: "226", label: "+226 Burkina Faso" },
  { code: "855", label: "+855 Cambodia" },
  { code: "237", label: "+237 Cameroon" },
  { code: "56", label: "+56 Chile" },
  { code: "86", label: "+86 China" },
  { code: "57", label: "+57 Colombia" },
  { code: "242", label: "+242 Congo" },
  { code: "506", label: "+506 Costa Rica" },
  { code: "385", label: "+385 Croatia" },
  { code: "53", label: "+53 Cuba" },
  { code: "357", label: "+357 Cyprus" },
  { code: "420", label: "+420 Czech Republic" },
  { code: "45", label: "+45 Denmark" },
  { code: "20", label: "+20 Egypt" },
  { code: "372", label: "+372 Estonia" },
  { code: "251", label: "+251 Ethiopia" },
  { code: "679", label: "+679 Fiji" },
  { code: "358", label: "+358 Finland" },
  { code: "33", label: "+33 France" },
  { code: "995", label: "+995 Georgia" },
  { code: "49", label: "+49 Germany" },
  { code: "233", label: "+233 Ghana" },
  { code: "30", label: "+30 Greece" },
  { code: "502", label: "+502 Guatemala" },
  { code: "852", label: "+852 Hong Kong" },
  { code: "36", label: "+36 Hungary" },
  { code: "354", label: "+354 Iceland" },
  { code: "62", label: "+62 Indonesia" },
  { code: "98", label: "+98 Iran" },
  { code: "964", label: "+964 Iraq" },
  { code: "353", label: "+353 Ireland" },
  { code: "972", label: "+972 Israel" },
  { code: "39", label: "+39 Italy" },
  { code: "81", label: "+81 Japan" },
  { code: "962", label: "+962 Jordan" },
  { code: "7", label: "+7 Kazakhstan/Russia" },
  { code: "254", label: "+254 Kenya" },
  { code: "965", label: "+965 Kuwait" },
  { code: "996", label: "+996 Kyrgyzstan" },
  { code: "856", label: "+856 Laos" },
  { code: "371", label: "+371 Latvia" },
  { code: "961", label: "+961 Lebanon" },
  { code: "218", label: "+218 Libya" },
  { code: "423", label: "+423 Liechtenstein" },
  { code: "370", label: "+370 Lithuania" },
  { code: "352", label: "+352 Luxembourg" },
  { code: "853", label: "+853 Macau" },
  { code: "60", label: "+60 Malaysia" },
  { code: "960", label: "+960 Maldives" },
  { code: "356", label: "+356 Malta" },
  { code: "230", label: "+230 Mauritius" },
  { code: "52", label: "+52 Mexico" },
  { code: "373", label: "+373 Moldova" },
  { code: "377", label: "+377 Monaco" },
  { code: "976", label: "+976 Mongolia" },
  { code: "212", label: "+212 Morocco" },
  { code: "95", label: "+95 Myanmar" },
  { code: "977", label: "+977 Nepal" },
  { code: "31", label: "+31 Netherlands" },
  { code: "64", label: "+64 New Zealand" },
  { code: "234", label: "+234 Nigeria" },
  { code: "47", label: "+47 Norway" },
  { code: "968", label: "+968 Oman" },
  { code: "92", label: "+92 Pakistan" },
  { code: "970", label: "+970 Palestine" },
  { code: "507", label: "+507 Panama" },
  { code: "595", label: "+595 Paraguay" },
  { code: "51", label: "+51 Peru" },
  { code: "63", label: "+63 Philippines" },
  { code: "48", label: "+48 Poland" },
  { code: "351", label: "+351 Portugal" },
  { code: "974", label: "+974 Qatar" },
  { code: "40", label: "+40 Romania" },
  { code: "250", label: "+250 Rwanda" },
  { code: "966", label: "+966 Saudi Arabia" },
  { code: "221", label: "+221 Senegal" },
  { code: "381", label: "+381 Serbia" },
  { code: "248", label: "+248 Seychelles" },
  { code: "65", label: "+65 Singapore" },
  { code: "421", label: "+421 Slovakia" },
  { code: "386", label: "+386 Slovenia" },
  { code: "27", label: "+27 South Africa" },
  { code: "82", label: "+82 South Korea" },
  { code: "34", label: "+34 Spain" },
  { code: "94", label: "+94 Sri Lanka" },
  { code: "46", label: "+46 Sweden" },
  { code: "41", label: "+41 Switzerland" },
  { code: "886", label: "+886 Taiwan" },
  { code: "992", label: "+992 Tajikistan" },
  { code: "255", label: "+255 Tanzania" },
  { code: "66", label: "+66 Thailand" },
  { code: "216", label: "+216 Tunisia" },
  { code: "90", label: "+90 Turkey" },
  { code: "993", label: "+993 Turkmenistan" },
  { code: "256", label: "+256 Uganda" },
  { code: "380", label: "+380 Ukraine" },
  { code: "598", label: "+598 Uruguay" },
  { code: "998", label: "+998 Uzbekistan" },
  { code: "58", label: "+58 Venezuela" },
  { code: "84", label: "+84 Vietnam" },
  { code: "967", label: "+967 Yemen" },
  { code: "260", label: "+260 Zambia" },
  { code: "263", label: "+263 Zimbabwe" }
] as const;

export const getPhoneLocalLimit = (countryCode = "91") => {
  const codeLength = normalizePhoneDigits(countryCode).length || 2;
  return countryCode === "91" ? 10 : Math.max(4, 15 - codeLength);
};

export const formatWhatsAppPhone = (value: string, countryCode = "91") => {
  const digits = normalizePhoneDigits(value);
  const cc = normalizePhoneDigits(countryCode);
  if (!digits) return "";
  if (!cc) return digits.length > 10 ? digits.slice(-10) : digits;
  if (digits.length > 10) return digits;
  if (digits.length === 10) return `${cc}${digits}`;
  return `${cc}${digits}`;
};

export const formatPhoneDisplay = (value: string) => {
  const digits = normalizePhoneDigits(value);
  if (!digits) return "";
  if (digits.length === 10) return `+91 ${digits}`;
  if (digits.startsWith("91") && digits.length >= 12) return `+${digits.slice(0, 2)} ${digits.slice(2, 7)} ${digits.slice(7, 12)}`;
  const country = [...PHONE_COUNTRY_CODES]
    .sort((a, b) => b.code.length - a.code.length)
    .find(({ code }) => digits.startsWith(code));
  if (country) return `+${country.code} ${digits.slice(country.code.length)}`;
  if (digits.length > 10) return `+${digits}`;
  return digits;
};
