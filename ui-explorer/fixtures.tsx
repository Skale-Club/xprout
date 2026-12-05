import { useState, type ComponentType, type ReactNode } from 'react';
import type { Product } from '@/types/database';
import { NO_CAPABILITIES } from '@/lib/service-modes';
import { computePrimaryForeground, readableTextColor } from '@/lib/color-utils';
import MenusClient from '@/app/(admin)/menus/MenusClient';
import OrdersClient from '@/app/(admin)/orders/OrdersClient';
import PlanHintCard from '@/components/admin/PlanHintCard';
import TranslationEditor, { type TranslationValues } from '@/components/admin/TranslationEditor';
import BranchPicker from '@/components/menu/BranchPicker';
import CartPanel from '@/components/menu/CartPanel';
import DishDetails from '@/components/menu/DishDetails';
import DishFeaturePill from '@/components/menu/DishFeaturePill';
import DishHeading from '@/components/menu/DishHeading';
import DishPageLink from '@/components/menu/DishPageLink';
import DishPhoto from '@/components/menu/DishPhoto';
import FeaturedCarousel from '@/components/menu/FeaturedCarousel';
import LanguagePicker from '@/components/menu/LanguagePicker';
import MenuPage from '@/components/menu/MenuPage';
import NoticePill from '@/components/menu/NoticePill';
import OptionThumb from '@/components/menu/OptionThumb';
import ProductModal from '@/components/menu/ProductModal';
import { QuickAddButton } from '@/components/menu/QuickAddButton';
import { formatMoney } from '@/components/menu/menu-i18n';
import { ctaStyle, ui } from '@/components/menu/menu-ui';
import { buildCartKey, type CartItem } from '@/components/menu/menu-utils';
import BottomSheet from '@/components/ui/BottomSheet';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Modal from '@/components/ui/Modal';
import MorsePositionIndicator from '@/components/ui/MorsePositionIndicator';
import PhoneField from '@/components/ui/PhoneField';
import {
  accent,
  categories,
  currency,
  details,
  language,
  menu,
  menus,
  optionGroups,
  orders,
  orderingCapabilities,
  orderingTenant,
  photographedTiramisu,
  primary,
  products,
  restaurantName,
  tenant,
  tenantId,
  tenantSlug,
  tiramisu,
  tiramisuPhoto,
} from './fixture-data';

const accentText = readableTextColor(accent);
const primaryText = computePrimaryForeground(primary);
const money = (price: number) => formatMoney(price, currency, language);
const fixtureFrame = 'menu-root mx-auto grid max-w-xl gap-4 p-4 sm:p-6';
function Panel({ children }: { children: ReactNode }) {
  return <main className={fixtureFrame}>{children}</main>;
}

function Action({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`${ui.cta} w-fit px-5`}
      style={ctaStyle(primary, primaryText)}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function DishHeadingFixture() {
  const [showPrice, setShowPrice] = useState(true);
  return (
    <Panel>
      <DishHeading
        name={tiramisu.name}
        size="sheet"
        price={showPrice ? money(tiramisu.price) : undefined}
        priceStyle={{ color: accentText }}
      />
      <Action onClick={() => setShowPrice((visible) => !visible)}>
        {showPrice ? 'Hide price' : 'Show price'}
      </Action>
    </Panel>
  );
}

function DishDetailsFixture() {
  const [dark, setDark] = useState(false);
  return (
    <Panel>
      <div className={dark ? 'rounded-xl bg-zinc-950 p-4' : 'p-4'}>
        <DishDetails details={details} tone={dark ? 'dark' : 'light'} />
      </div>
      <Action onClick={() => setDark((value) => !value)}>
        {dark ? 'Light surface' : 'Dark surface'}
      </Action>
    </Panel>
  );
}

function DishFeaturePillFixture() {
  return (
    <Panel>
      <div className="flex flex-wrap gap-2">
        <DishFeaturePill tag="popular" lang={language} />
        <DishFeaturePill tag="vegetarian" lang={language} />
      </div>
    </Panel>
  );
}

function NoticePillFixture() {
  const [minutes, setMinutes] = useState(30);
  return (
    <Panel>
      <div>
        <NoticePill lang={language} minutes={minutes} />
      </div>
      <Action onClick={() => setMinutes((value) => (value === 30 ? 90 : 30))}>
        Change notice period
      </Action>
    </Panel>
  );
}

function QuickAddButtonFixture() {
  const [count, setCount] = useState(0);
  return (
    <Panel>
      <div className="flex items-center justify-between rounded-xl bg-menu p-3">
        <DishHeading name={tiramisu.name} price={money(tiramisu.price)} size="sheet" />
        <QuickAddButton
          label="Add House tiramisu"
          quantity={count}
          onAdd={() => setCount((value) => value + 1)}
          badgeColor={accent}
          badgeText={computePrimaryForeground(accent)}
        />
      </div>
    </Panel>
  );
}

function FeaturedCarouselFixture() {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <Panel>
      <FeaturedCarousel
        items={(clone) =>
          products.map((product) => (
            <button
              key={product.id}
              type="button"
              tabIndex={clone ? -1 : 0}
              onClick={() => setSelected(product.name)}
              className="w-48 shrink-0 rounded-2xl bg-menu p-4 text-left shadow-card"
            >
              <span className={ui.dishTitleCompact}>{product.name}</span>
              <span className="block text-sm" style={{ color: accentText }}>
                {money(product.price)}
              </span>
            </button>
          ))
        }
      />
      {selected && <output className="text-sm text-zinc-600">{selected}</output>}
    </Panel>
  );
}

function LanguagePickerFixture() {
  const [selected, setSelected] = useState(language);
  return (
    <Panel>
      <LanguagePicker
        languages={['en', 'es', 'pt']}
        value={selected}
        onChange={setSelected}
        label="Menu language"
        align="left"
      />
    </Panel>
  );
}

function DishPhotoFixture() {
  return (
    <Panel>
      {tiramisuPhoto && (
        <div className="relative aspect-square max-w-96 overflow-hidden rounded-2xl">
          <DishPhoto src={tiramisuPhoto} alt={tiramisu.name} sizes="(max-width: 420px) 100vw, 384px" />
        </div>
      )}
    </Panel>
  );
}

function OptionThumbFixture() {
  return (
    <Panel>
      <div className="flex items-center gap-2">
        <OptionThumb option={{ image_url: null }} /> <span>Individual serving</span>
      </div>
    </Panel>
  );
}

function DishPageLinkFixture() {
  return (
    <Panel>
      <DishPageLink lang={language} href="/harbor-leaf-fixture/dinner/house-tiramisu" />
    </Panel>
  );
}

function PhoneFieldFixture() {
  const [value, setValue] = useState('+16175550127');
  return (
    <Panel>
      <label className="text-sm font-medium" htmlFor="preview-phone">
        Contact phone
      </label>
      <PhoneField
        id="preview-phone"
        value={value}
        onChange={setValue}
        countryLabel="Country code"
        countrySearchLabel="Search countries"
        phoneContext={{ country: 'US', currency }}
      />
    </Panel>
  );
}

function MorsePositionIndicatorFixture() {
  const [index, setIndex] = useState(1);
  return (
    <Panel>
      <MorsePositionIndicator index={index} total={5} label={`Slide ${index + 1} of 5`} />
      <Action onClick={() => setIndex((value) => (value + 1) % 5)}>Next slide</Action>
    </Panel>
  );
}

function BottomSheetFixture() {
  const [open, setOpen] = useState(true);
  return (
    <Panel>
      <Action onClick={() => setOpen(true)}>Open order sheet</Action>
      <BottomSheet
        open={open}
        ariaLabel="Order details"
        onClose={() => setOpen(false)}
        detents="medium-large"
      >
        <div className="space-y-3 p-5">
          <h2 className={ui.sheetTitle}>Order details</h2>
          <p>{tiramisu.name}</p>
          <Action onClick={() => setOpen(false)}>Done</Action>
        </div>
      </BottomSheet>
    </Panel>
  );
}

function ConfirmDialogFixture() {
  const [open, setOpen] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <Panel>
      <Action onClick={() => setOpen(true)}>Remove dish</Action>
      <ConfirmDialog
        open={open}
        title="Remove this dish?"
        message="Remove the dish from this sample menu."
        confirmLabel="Remove dish"
        onConfirm={() => {
          setConfirmed(true);
          setOpen(false);
        }}
        onCancel={() => setOpen(false)}
      />
      {confirmed && <output>Sample dish removed</output>}
    </Panel>
  );
}

function ModalFixture() {
  const [open, setOpen] = useState(true);
  return (
    <Panel>
      <Action onClick={() => setOpen(true)}>Edit menu</Action>
      <Modal open={open} title="Edit menu" onClose={() => setOpen(false)}>
        <label className="grid gap-2 text-sm">
          Name <input className="rounded-lg border border-zinc-200 p-3" defaultValue={menu.name} />
        </label>
      </Modal>
    </Panel>
  );
}

function PlanHintCardFixture() {
  return (
    <Panel>
      <PlanHintCard
        groups={[{ planName: 'Menu + Orders', labels: ['Kitchen orders', 'Table service'] }]}
      />
    </Panel>
  );
}

function TranslationEditorFixture() {
  const [values, setValues] = useState<TranslationValues>({ es: { name: 'Tiramisú de la casa' } });
  return (
    <Panel>
      <TranslationEditor
        baseLanguage="en"
        languages={['es', 'pt']}
        fields={[{ key: 'name', label: 'Dish name', base: tiramisu.name }]}
        values={values}
        onChange={setValues}
      />
    </Panel>
  );
}

function BranchPickerFixture() {
  return (
    <BranchPicker
      tenantName={restaurantName}
      tenantSlug={tenantSlug}
      locations={[
        {
          id: 'fixture-harbor',
          name: 'Harbor dining room',
          slug: 'harbor',
          address: '18 Example Wharf',
          city: 'Boston',
          phone: null,
          business_hours: null,
        },
        {
          id: 'fixture-market',
          name: 'Market kitchen',
          slug: 'market',
          address: '42 Example Street',
          city: 'Boston',
          phone: null,
          business_hours: null,
        },
      ]}
    />
  );
}

const cartSeed: CartItem[] = [
  {
    product: tiramisu,
    selectedOptions: { 'Serving size': 'Individual' },
    quantity: 2,
    unitPrice: tiramisu.price,
    cartKey: buildCartKey(tiramisu.id, { 'Serving size': 'Individual' }),
  },
];

function CartFixture() {
  const [cart, setCart] = useState(cartSeed);
  const [open, setOpen] = useState(true);
  const [notice, setNotice] = useState('');
  return (
    <Panel>
      <Action onClick={() => setOpen(true)}>Open sample order</Action>
      {notice && <output>{notice}</output>}
      <CartPanel
        cart={cart}
        currency={currency}
        lang={language}
        primaryColor={primary}
        priceColor={accentText}
        open={open}
        onClose={() => setOpen(false)}
        onCheckout={() => {
          setNotice('Checkout is disabled in the fixture.');
          setOpen(false);
        }}
        onEdit={() => {
          setNotice('Item selected');
          setOpen(false);
        }}
        onRemove={(key) => setCart((items) => items.filter((item) => item.cartKey !== key))}
        onUpdateQuantity={(key, quantity) =>
          setCart((items) => items.map((item) => (item.cartKey === key ? { ...item, quantity } : item)))
        }
      />
    </Panel>
  );
}

function DishFixture({ ordering = false }: { ordering?: boolean }) {
  const [open, setOpen] = useState(true);
  const [cart, setCart] = useState<Record<string, number>>({});
  const quantityFor = (options: Record<string, unknown>) =>
    cart[buildCartKey(tiramisu.id, options)] ?? 0;
  const changeQuantity = (options: Record<string, unknown>, delta: number) => {
    const key = buildCartKey(tiramisu.id, options);
    setCart((items) => ({ ...items, [key]: Math.max(0, (items[key] ?? 0) + delta) }));
  };
  const interactive = ordering && orderingCapabilities.guestOrdering;
  return (
    <Panel>
      <Action onClick={() => setOpen(true)}>Open dish</Action>
      {open && (
        <ProductModal
          product={photographedTiramisu}
          primaryColor={primary}
          priceColor={accentText}
          currency={currency}
          lang={language}
          onClose={() => setOpen(false)}
          details={details}
          optionGroups={optionGroups}
          showcase={!interactive}
          onAddToCart={
            interactive
              ? (options, _price, _note, _mods, _editor, quantity) =>
                  changeQuantity(options, quantity ?? 1)
              : undefined
          }
          cartQuantityFor={interactive ? quantityFor : undefined}
          onDecreaseCartQuantity={interactive ? (options) => changeQuantity(options, -1) : undefined}
          itemNotesEnabled={interactive && orderingCapabilities.itemNotes}
        />
      )}
    </Panel>
  );
}

function MenuScenario({
  ordering = false,
  empty = false,
  feed = false,
}: {
  ordering?: boolean;
  empty?: boolean;
  feed?: boolean;
}) {
  const dishes: Product[] = empty ? [] : feed ? [photographedTiramisu] : products;
  return (
    <MenuPage
      tenant={ordering ? orderingTenant : tenant}
      categories={empty ? [] : categories}
      products={dishes}
      menu={menu}
      initialLanguage={language}
      initialView={feed ? 'feed' : 'list'}
      capabilities={ordering ? orderingCapabilities : NO_CAPABILITIES}
      optionGroupsByProductId={{ [tiramisu.id]: optionGroups }}
    />
  );
}

function AdminMenus({ empty = false }: { empty?: boolean }) {
  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-6">
      <MenusClient
        menus={empty ? [] : menus}
        tenantSlug={tenantSlug}
        activeMenuId={empty ? null : menu.id}
      />
    </main>
  );
}

function AdminOrders({ empty = false }: { empty?: boolean }) {
  return (
    <main className="mx-auto max-w-7xl p-4 sm:p-6">
      <OrdersClient
        initialOrders={empty ? [] : orders}
        tenantId={tenantId}
        currency={currency}
        restaurantName={restaurantName}
        timeZone="America/New_York"
        amberThreshold={10}
        redThreshold={20}
      />
    </main>
  );
}

export const componentFixtures: Record<string, ComponentType> = {
  BottomSheet: BottomSheetFixture,
  BranchPicker: BranchPickerFixture,
  CartPanel: CartFixture,
  ConfirmDialog: ConfirmDialogFixture,
  DishDetails: DishDetailsFixture,
  DishFeaturePill: DishFeaturePillFixture,
  DishHeading: DishHeadingFixture,
  DishPageLink: DishPageLinkFixture,
  DishPhoto: DishPhotoFixture,
  FeaturedCarousel: FeaturedCarouselFixture,
  LanguagePicker: LanguagePickerFixture,
  Modal: ModalFixture,
  MorsePositionIndicator: MorsePositionIndicatorFixture,
  NoticePill: NoticePillFixture,
  OptionThumb: OptionThumbFixture,
  PhoneField: PhoneFieldFixture,
  PlanHintCard: PlanHintCardFixture,
  ProductModal: () => <DishFixture />,
  QuickAddButton: QuickAddButtonFixture,
  TranslationEditor: TranslationEditorFixture,
};

export const screenFixtures: Record<string, ComponentType> = {
  'menu-list': () => <MenuScenario />,
  'menu-ordering': () => <MenuScenario ordering />,
  'menu-empty': () => <MenuScenario empty />,
  'menu-feed': () => <MenuScenario feed />,
  'dish-details': () => <DishFixture />,
  'dish-ordering': () => <DishFixture ordering />,
  'admin-menus': () => <AdminMenus />,
  'admin-menus-empty': () => <AdminMenus empty />,
  'admin-orders': () => <AdminOrders />,
  'admin-orders-empty': () => <AdminOrders empty />,
};
