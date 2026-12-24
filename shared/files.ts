// 店长交来的文件是什么，页面和后台认法一样。
interface Named { name: string; type: string }
export const isPhoto = (f: Named) => f.type.startsWith('image/') || /\.hei[cf]$/i.test(f.name);
export const isDocument = (f: Named) => /\.(pdf|docx?)$/i.test(f.name);
