// 장소 이름·업종으로 실내/실외와 큰 분류를 판단합니다.

const OUTDOOR = /(공원|산책|한강|정원|수목원|숲|해수욕장|해변|바다|산$|등산|전망|캠핑|야외|테라스|루프탑|유원지|놀이공원|동물원|식물원|호수|계곡|둘레길|광장)/;
const INDOOR = /(카페|디저트|베이커리|빵|음식점|식당|한식|중식|일식|양식|술집|바$|이자카야|펍|와인|전시|미술관|박물관|갤러리|서점|책방|쇼핑|백화점|영화|공방|팝업|소품|만화|보드게임|방탈출|찜질방|스파|라멘|스시|초밥|파스타|피자|버거|고기|국밥|분식|냉면|돈까스|브런치)/;
const MEAL = /(음식점|식당|한식|중식|일식|양식|고기|국밥|라멘|스시|초밥|파스타|피자|버거|분식|냉면|돈까스|브런치)/;
const CAFE = /(카페|디저트|베이커리|빵|케이크|도넛)/;
const NIGHT = /(술집|바$|바,|이자카야|펍|와인|포차|호프|칵테일)/;
const CULTURE = /(전시|미술관|박물관|갤러리|서점|책방|공방|팝업|영화|소품)/;

function placeKind(p) {
  const s = `${p.category || ''} ${p.name || ''}`;
  return {
    outdoor: OUTDOOR.test(s),
    indoor: INDOOR.test(s) && !OUTDOOR.test(p.category || ''),
    meal: MEAL.test(s),
    cafe: CAFE.test(s),
    night: NIGHT.test(s),
    culture: CULTURE.test(s),
  };
}

// 실내 / 실외 / 모름
function placeSetting(p) {
  const k = placeKind(p);
  if (k.outdoor && !k.indoor) return 'outdoor';
  if (k.indoor) return 'indoor';
  if (k.outdoor) return 'outdoor';
  return 'unknown';
}

const SETTING_LABEL = { indoor: '실내', outdoor: '야외', unknown: '실내·야외 확인 필요' };

// 취향을 묶는 큰 분류. 세부 업종(카페, 라멘…)보다 넓게 보고 싶을 때 써요.
function placeGroup(p) {
  const k = placeKind(p);
  if (k.cafe) return 'cafe';
  if (k.night) return 'night';
  if (k.meal) return 'meal';
  if (k.culture) return 'culture';
  if (k.outdoor) return 'outdoor';
  return 'etc';
}
const GROUP_LABEL = { cafe: '카페·디저트', meal: '식당', night: '술집·바', culture: '전시·문화', outdoor: '야외·산책', etc: '기타' };

module.exports = { placeKind, placeSetting, placeGroup, SETTING_LABEL, GROUP_LABEL };
