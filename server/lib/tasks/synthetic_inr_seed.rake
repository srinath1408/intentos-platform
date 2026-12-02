# frozen_string_literal: true

namespace :synthetic_inr do
  desc 'Idempotently populate base INR retail prices and synthetic Indian customers/orders (DRY_RUN=true by default; pass DRY_RUN=false to write)'
  task seed: :environment do
    SyntheticInrSeeder.new(dry_run: ENV.fetch('DRY_RUN', 'true') != 'false').run
  end
end

class SyntheticInrSeeder
  # Synthetic pricing policy assumption (NOT a live/actual FX rate):
  # Multiply each variant's existing USD base retail price by 85 and round to
  # clean ₹...9 retail price points: ((usd * 85) / 10.0).round * 10 - 1.
  SYNTHETIC_USD_TO_INR_MULTIPLIER = 85

  BOGUS_SUCCESS_CARD = '4111111111111111'
  BOGUS_FAILURE_CARD = '4000000000000002'

  INDIAN_CUSTOMERS = [
    { email: 'aarav.sharma@example.in', first_name: 'Aarav', last_name: 'Sharma', phone: '+91-9820112233',
      address1: '402 Sea Breeze Apartments, Bandra West', city: 'Mumbai', state_abbr: 'MH', postal_code: '400050' },
    { email: 'priya.nair@example.in', first_name: 'Priya', last_name: 'Nair', phone: '+91-9845023344',
      address1: '18 Indiranagar 100 Feet Road', city: 'Bengaluru', state_abbr: 'KA', postal_code: '560038' },
    { email: 'rohan.verma@example.in', first_name: 'Rohan', last_name: 'Verma', phone: '+91-9811134455',
      address1: 'B-24 Greater Kailash Part 1', city: 'New Delhi', state_abbr: 'DL', postal_code: '110048' },
    { email: 'ananya.iyer@example.in', first_name: 'Ananya', last_name: 'Iyer', phone: '+91-9840045566',
      address1: '12 Cathedral Road, Gopalapuram', city: 'Chennai', state_abbr: 'TN', postal_code: '600086' },
    { email: 'vikram.patel@example.in', first_name: 'Vikram', last_name: 'Patel', phone: '+91-9825056677',
      address1: '701 Sindhu Bhavan Road, Bodakdev', city: 'Ahmedabad', state_abbr: 'GJ', postal_code: '380054' },
    { email: 'meera.kulkarni@example.in', first_name: 'Meera', last_name: 'Kulkarni', phone: '+91-9822067788',
      address1: '55 Koregaon Park Lane 6', city: 'Pune', state_abbr: 'MH', postal_code: '411001' }
  ].freeze

  # Distribution of 34 synthetic orders across realistic Spree 6.0.7 lifecycles:
  # - 14 delivered (placed + paid + delivered)
  # -  8 fulfilled (placed + paid + fulfilled/shipped)
  # -  5 unfulfilled (placed + paid + unfulfilled)
  # -  4 canceled (canceled + refunded + canceled)
  # -  3 payment_retry (placed + paid after an initial Bogus Gateway failure)
  # Plus 2 failed-checkout carts (cart with failed Bogus Gateway payment, never placed)
  ORDER_PLAN = (
    (1..14).map { |i| { key: format('SYNTH-IN-%03d', i), lifecycle: :delivered, days_ago: 28 - i } } +
    (15..22).map { |i| { key: format('SYNTH-IN-%03d', i), lifecycle: :fulfilled, days_ago: 25 - i } } +
    (23..27).map { |i| { key: format('SYNTH-IN-%03d', i), lifecycle: :unfulfilled, days_ago: 29 - i } } +
    (28..31).map { |i| { key: format('SYNTH-IN-%03d', i), lifecycle: :canceled, days_ago: 35 - i } } +
    (32..34).map { |i| { key: format('SYNTH-IN-%03d', i), lifecycle: :payment_retry, days_ago: 36 - i } }
  ).freeze

  FAILED_CART_KEYS = %w[SYNTH-FAIL-CART-001 SYNTH-FAIL-CART-002].freeze

  def initialize(dry_run: true)
    @dry_run = dry_run
    @summary = {
      prices_upserted: 0,
      customers_reused: 0,
      customers_created: 0,
      orders_skipped: 0,
      orders_created: Hash.new(0),
      payments_succeeded: 0,
      payments_failed: 0,
      failed_carts_created: 0,
      failed_carts_skipped: 0,
      errors: []
    }
  end

  def run
    verify_safe_environment!

    @store = Spree::Store.default
    @market = @store.markets.find_by(default: true) || @store.markets.first
    @channel = @store.channels.find_by(default: true) || @store.channels.first
    @india = Spree::Country.find_by_iso!('IN')
    @bogus_gateway = Spree::PaymentMethod.find_by!(type: 'Spree::Gateway::Bogus', active: true)
    @shipping_methods = Spree::ShippingMethod.where(name: %w[Standard Express]).to_a
    @shipping_methods = Spree::ShippingMethod.limit(2).to_a if @shipping_methods.empty?

    print_header

    Spree::Current.set(store: @store, market: @market, channel: @channel) do
      seed_inr_base_prices
      customers = prepare_indian_customers
      seed_orders(customers)
      seed_failed_checkout_carts(customers)
    end

    print_summary
  end

  private

  attr_reader :dry_run, :summary, :store, :market, :channel, :india, :bogus_gateway, :shipping_methods

  def verify_safe_environment!
    db_name = ActiveRecord::Base.connection_db_config.database.to_s
    raise 'Refusing to run outside development environment' unless Rails.env.development?
    raise "Refusing to run against database '#{db_name}'; only 'spree_development' is allowed" unless db_name == 'spree_development'

    @db_name = db_name
  end

  def print_header
    puts '=' * 72
    puts "Synthetic INR Seed (#{dry_run ? 'DRY RUN - NO WRITES' : 'LIVE WRITE MODE'})"
    puts "Rails.env=#{Rails.env} | Database=#{@db_name} | Store=#{store.name} (#{store.default_currency})"
    puts '=' * 72
  end

  def compute_inr_amount(usd_amount)
    return nil if usd_amount.nil? || usd_amount <= 0

    ((usd_amount.to_f * SYNTHETIC_USD_TO_INR_MULTIPLIER) / 10.0).round * 10 - 1
  end

  def seed_inr_base_prices
    variants = Spree::Variant.order(:id).to_a
    usd_prices = Spree::Price.where(variant_id: variants.map(&:id), currency: 'USD', price_list_id: nil)
                             .index_by(&:variant_id)
    existing_inr = Spree::Price.where(variant_id: variants.map(&:id), currency: 'INR', price_list_id: nil)
                               .where.not(amount: nil)
                               .index_by(&:variant_id)

    rows = variants.filter_map do |variant|
      usd_price = usd_prices[variant.id]
      next if usd_price&.amount.blank?

      inr_amount = compute_inr_amount(usd_price.amount)
      compare_at = usd_price.compare_at_amount.to_f.positive? ? compute_inr_amount(usd_price.compare_at_amount) : nil

      {
        variant_id: variant.id,
        currency: 'INR',
        price_list_id: nil,
        amount: inr_amount,
        compare_at_amount: compare_at
      }
    end

    puts "\n[Pricing] Active variants: #{variants.size} | USD base prices: #{usd_prices.size} | Existing INR base prices: #{existing_inr.size}"
    puts "[Pricing] Prepared #{rows.size} INR base retail price rows (USD x #{SYNTHETIC_USD_TO_INR_MULTIPLIER}, rounded to ₹...9)"
    rows.first(3).each do |r|
      usd_val = usd_prices[r[:variant_id]].amount.to_f
      puts "  Sample variant_id=#{r[:variant_id]}: USD #{usd_val} -> INR ₹#{r[:amount]}"
    end

    if dry_run
      summary[:prices_upserted] = rows.size
      return
    end

    result = Spree::Prices::BulkUpsert.call(rows: rows)
    raise "Spree::Prices::BulkUpsert failed: #{result.error}" if result.failure?

    summary[:prices_upserted] = result.value[:price_count]
    puts "[Pricing] Upserted #{summary[:prices_upserted]} base INR prices via Spree::Prices::BulkUpsert."
  end

  def prepare_indian_customers
    existing_indian = Spree.customer_class.where(email: INDIAN_CUSTOMERS.map { |c| c[:email] }).index_by(&:email)
    reused_existing = Spree.customer_class.limit(4).to_a

    puts "\n[Customers] Existing total customers: #{Spree.customer_class.count}"
    INDIAN_CUSTOMERS.each do |attrs|
      if existing_indian[attrs[:email]]
        summary[:customers_reused] += 1
      else
        summary[:customers_created] += 1
      end
    end
    puts "[Customers] Synthetic Indian profiles: #{summary[:customers_reused]} existing, #{summary[:customers_created]} to create (also reusing #{reused_existing.size} existing customers)"

    return INDIAN_CUSTOMERS.map { |c| c.merge(record: existing_indian[c[:email]]) } if dry_run

    INDIAN_CUSTOMERS.map do |attrs|
      customer = existing_indian[attrs[:email]] || Spree.customer_class.create!(
        email: attrs[:email],
        password: 'SpreeIndia!2026',
        password_confirmation: 'SpreeIndia!2026',
        first_name: attrs[:first_name],
        last_name: attrs[:last_name]
      )
      attrs.merge(record: customer)
    end
  end

  def seed_orders(customers)
    existing_keys = Spree::Order.where("metadata ->> 'synthetic_seed_key' IS NOT NULL")
                                .pluck(Arel.sql("metadata ->> 'synthetic_seed_key'"))
                                .to_set

    eligible_variants = Spree::Variant.joins(:stock_levels)
                                      .where('spree_stock_levels.count_on_hand > 0')
                                      .distinct
                                      .order(:id)
                                      .to_a

    puts "\n[Orders] Planned: #{ORDER_PLAN.size} orders | Already seeded: #{existing_keys.size} | In-stock variants available: #{eligible_variants.size}"

    if dry_run
      ORDER_PLAN.each do |spec|
        if existing_keys.include?(spec[:key])
          summary[:orders_skipped] += 1
        else
          summary[:orders_created][spec[:lifecycle]] += 1
          if spec[:lifecycle] == :payment_retry
            summary[:payments_failed] += 1
            summary[:payments_succeeded] += 1
          else
            summary[:payments_succeeded] += 1
          end
        end
      end
      return
    end

    ORDER_PLAN.each_with_index do |spec, idx|
      if existing_keys.include?(spec[:key])
        summary[:orders_skipped] += 1
        next
      end

      customer_info = customers[idx % customers.size]
      variant = eligible_variants[idx % eligible_variants.size]
      shipping_method = shipping_methods[idx % shipping_methods.size]

      create_synthetic_order(spec, customer_info, variant, shipping_method)
    rescue StandardError => e
      summary[:errors] << "#{spec[:key]}: #{e.class} - #{e.message}"
    end
  end

  def create_synthetic_order(spec, customer_info, variant, shipping_method)
    customer = customer_info[:record]
    address_attrs = build_indian_address_attrs(customer_info)

    cart_result = Spree::Carts::Create.call(
      params: {
        store: store,
        customer: customer,
        currency: 'INR',
        market: market,
        channel: channel,
        email: customer.email,
        shipping_address: address_attrs,
        billing_address: address_attrs,
        items: [{ variant_id: variant.id, quantity: 1 }]
      }
    )
    raise "Cart create failed: #{cart_result.error}" if cart_result.failure?

    cart = cart_result.value
    cart.update!(metadata: { 'synthetic_seed_key' => spec[:key] })

    adv_result = Spree::Checkout::Advance.call(order: cart, shipping_method_id: shipping_method.id)
    raise "Advance failed: #{adv_result.error}" if adv_result.failure?

    cart.reload

    if spec[:lifecycle] == :payment_retry
      # First attempt with failing Bogus card via Spree's Carts::Complete -> rolls back draft order, keeps failed payment on cart
      fail_card = create_bogus_card(customer, BOGUS_FAILURE_CARD, '4242')
      cart.payments.create!(payment_method: bogus_gateway, source: fail_card, amount: cart.total)
      fail_complete = Spree::Carts::Complete.call(cart: cart)
      summary[:payments_failed] += 1 if fail_complete.failure?
      cart.reload
    end

    # Valid Bogus card payment -> create_profile stores BGS-* profile so Carts::Complete succeeds on reload
    ok_card = create_bogus_card(customer, BOGUS_SUCCESS_CARD, '1111')
    ok_payment = cart.payments.create!(payment_method: bogus_gateway, source: ok_card, amount: cart.total)
    bogus_gateway.create_profile(ok_payment)

    complete_result = Spree::Carts::Complete.call(cart: cart)
    raise "Carts::Complete failed: #{complete_result.error}" if complete_result.failure?

    order = complete_result.value
    order = order.orders.first if order.is_a?(Spree::OrderGroup)
    summary[:payments_succeeded] += 1

    apply_post_placement_lifecycle!(order, spec)
    summary[:orders_created][spec[:lifecycle]] += 1
  end

  def apply_post_placement_lifecycle!(order, spec)
    case spec[:lifecycle]
    when :fulfilled
      fulfill_order!(order)
    when :delivered
      fulfill_order!(order, mark_delivered: true)
    when :canceled
      cancel_result = Spree::Orders::Cancel.call(
        order: order,
        refund_payments: true,
        note: 'Synthetic customer cancellation',
        notify_customer: false
      )
      raise "Cancel failed: #{cancel_result.error}" if cancel_result.failure?
    end
  end

  def fulfill_order!(order, mark_delivered: false)
    order.fulfillments.reload.each do |fulfillment|
      next if fulfillment.fulfilled? || fulfillment.delivered?

      res = Spree::Fulfillments::Fulfill.call(
        fulfillment: fulfillment,
        tracking: "IN#{order.number}TRK",
        tracking_carrier: 'BlueDart'
      )
      raise "Fulfill failed: #{res.error}" if res.failure?

      if mark_delivered
        del_res = Spree::Fulfillments::MarkDelivered.call(
          fulfillment: res.value,
          notify_customer: false
        )
        raise "MarkDelivered failed: #{del_res.error}" if del_res.failure?
      end
    end
  end

  def seed_failed_checkout_carts(customers)
    existing_cart_keys = Spree::Cart.where("metadata ->> 'synthetic_seed_key' IS NOT NULL")
                                    .pluck(Arel.sql("metadata ->> 'synthetic_seed_key'"))
                                    .to_set
    variant = Spree::Variant.joins(:stock_levels).where('spree_stock_levels.count_on_hand > 0').first

    if dry_run
      FAILED_CART_KEYS.each do |key|
        if existing_cart_keys.include?(key)
          summary[:failed_carts_skipped] += 1
        else
          summary[:failed_carts_created] += 1
          summary[:payments_failed] += 1
        end
      end
      return
    end

    FAILED_CART_KEYS.each_with_index do |key, idx|
      if existing_cart_keys.include?(key)
        summary[:failed_carts_skipped] += 1
        next
      end

      customer_info = customers[idx % customers.size]
      customer = customer_info[:record]
      address_attrs = build_indian_address_attrs(customer_info)

      cart_res = Spree::Carts::Create.call(
        params: {
          store: store,
          customer: customer,
          currency: 'INR',
          market: market,
          channel: channel,
          email: customer.email,
          shipping_address: address_attrs,
          billing_address: address_attrs,
          items: [{ variant_id: variant.id, quantity: 1 }]
        }
      )
      raise "Cart create failed: #{cart_res.error}" if cart_res.failure?

      cart = cart_res.value
      cart.update!(metadata: { 'synthetic_seed_key' => key })

      adv_res = Spree::Checkout::Advance.call(order: cart, shipping_method_id: shipping_methods.first.id)
      raise "Advance failed: #{adv_res.error}" if adv_res.failure?

      cart.reload

      fail_card = create_bogus_card(customer, BOGUS_FAILURE_CARD, '0002')
      cart.payments.create!(payment_method: bogus_gateway, source: fail_card, amount: cart.total)
      Spree::Carts::Complete.call(cart: cart) # Expected failure from Bogus Gateway

      summary[:failed_carts_created] += 1
      summary[:payments_failed] += 1
    rescue StandardError => e
      cart&.destroy if cart&.persisted? && cart.payments.empty?
      summary[:errors] << "#{key}: #{e.class} - #{e.message}"
    end
  end

  def create_bogus_card(customer, number, last_digits)
    Spree::CreditCard.create!(
      customer: customer,
      payment_method: bogus_gateway,
      name: "#{customer.first_name} #{customer.last_name}",
      number: number,
      last_digits: last_digits,
      month: '12',
      year: (Time.current.year + 2).to_s,
      verification_value: '123'
    )
  end

  def build_indian_address_attrs(info)
    {
      first_name: info[:first_name],
      last_name: info[:last_name],
      address1: info[:address1],
      city: info[:city],
      state_abbr: info[:state_abbr],
      postal_code: info[:postal_code],
      country_code: 'IN',
      phone: info[:phone]
    }
  end

  def print_summary
    puts "\n#{'=' * 72}"
    puts "Execution Summary (#{dry_run ? 'DRY RUN' : 'COMPLETED'})"
    puts '=' * 72
    puts "  INR Base Retail Prices: #{summary[:prices_upserted]}"
    puts "  Indian Customers:       reused=#{summary[:customers_reused]}, new=#{summary[:customers_created]}"
    puts "  Orders Created:         #{summary[:orders_created].inspect} (total=#{summary[:orders_created].values.sum})"
    puts "  Orders Skipped:         #{summary[:orders_skipped]}"
    puts "  Failed Checkout Carts:  created=#{summary[:failed_carts_created]}, skipped=#{summary[:failed_carts_skipped]}"
    puts "  Bogus Gateway Payments: succeeded=#{summary[:payments_succeeded]}, failed=#{summary[:payments_failed]}"
    puts "  Errors:                 #{summary[:errors].empty? ? 'none' : summary[:errors].join(' | ')}"
    puts '=' * 72
  end
end
