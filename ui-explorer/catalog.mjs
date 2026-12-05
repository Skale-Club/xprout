export const tokenFile = 'src/app/globals.css';

export const scenarios = [
  ['menu-list', 'Public menu', 'Customer', 'components/menu/MenuPage.tsx'],
  ['menu-ordering', 'Ordering menu', 'Customer', 'components/menu/MenuPage.tsx'],
  ['menu-empty', 'Empty menu', 'Customer', 'components/menu/MenuPage.tsx'],
  ['menu-feed', 'Visual feed', 'Customer', 'components/menu/MenuPage.tsx'],
  ['dish-details', 'Dish details', 'Customer', 'components/menu/ProductModal.tsx'],
  ['dish-ordering', 'Dish options', 'Customer', 'components/menu/ProductModal.tsx'],
  ['admin-menus', 'Menu management', 'Admin', 'app/(admin)/menus/MenusClient.tsx'],
  ['admin-menus-empty', 'Menu management — empty', 'Admin', 'app/(admin)/menus/MenusClient.tsx'],
  ['admin-orders', 'Kitchen orders', 'Admin', 'app/(admin)/orders/OrdersClient.tsx'],
  ['admin-orders-empty', 'Kitchen orders — empty', 'Admin', 'app/(admin)/orders/OrdersClient.tsx'],
].map(([id, name, group, file]) => ({ id, scenario: id, name, group, file: 'src/' + file, kind: 'screen', fixture: true }));

export const componentFixtures = new Map([
  ['admin/PlanHintCard'],
  ['admin/TranslationEditor'],
  ['menu/BranchPicker'],
  ['menu/CartPanel'],
  ['menu/DishDetails'],
  ['menu/DishFeaturePill'],
  ['menu/DishHeading'],
  ['menu/DishPageLink'],
  ['menu/DishPhoto'],
  ['menu/FeaturedCarousel'],
  ['menu/LanguagePicker'],
  ['menu/NoticePill'],
  ['menu/OptionThumb'],
  ['menu/ProductModal'],
  ['menu/QuickAddButton', 'QuickAddButton'],
  ['ui/BottomSheet'],
  ['ui/ConfirmDialog'],
  ['ui/Modal'],
  ['ui/MorsePositionIndicator'],
  ['ui/PhoneField'],
].map(([file, name = 'default']) => ['src/components/' + file + '.tsx', new Set([name])]));
