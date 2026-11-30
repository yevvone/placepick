// 장소 정보에서 지역과 대표 업종을 뽑아요.
function inferRegion(address = '') {
  const parts = address.replace(/\s+/g, ' ').trim().split(' ');
  const gu = parts.find((p) => /(구|군)$/.test(p));
  const si = parts.find((p) => /(시)$/.test(p) && !/특별시|광역시/.test(p));
  return gu || si || parts[0] || '';
}

// 네이버 카테고리 "음식점>카페,디저트" → "카페"
function shortCategory(category = '') {
  const last = category.split('>').pop() || '';
  return last.split(',')[0].trim() || category;
}

module.exports = { inferRegion, shortCategory };
