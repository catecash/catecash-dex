//! Local standing-offer signing prototype. No broadcast or key storage.
use secp256k1::{Message, PublicKey, SecretKey};
use serde::{Deserialize, Serialize};
use zcash_primitives::transaction::sighash::{PrecomputedSighashData, SignableInput};
use zcash_primitives::transaction::{
    Authorized as TxAuthorized, Transaction, TransactionData, TxVersion, Unauthorized,
};
use zcash_protocol::{
    consensus::{BlockHeight, BranchId},
    value::Zatoshis,
};
use zcash_script::script::Code;
use zcash_transparent::{
    address::{Script, TransparentAddress},
    builder::TransparentBuilder,
    bundle::{Authorized as TransparentAuthorized, Bundle, OutPoint, TxIn, TxOut},
    sighash::{SighashType, SignableInput as TransparentSignableInput},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Coin {
    /// Transaction hash in internal outpoint byte order, not RPC display order.
    pub txid: [u8; 32],
    pub vout: u32,
    pub value_zat: u64,
    pub pubkey: Vec<u8>,
    pub script_sig: Vec<u8>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SignedOffer {
    pub seller: [Coin; 2],
    pub sale_record: Vec<u8>,
    pub payout_zat: u64,
    pub expiry_height: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SignedIntentOffer {
    pub seller: [Coin; 2],
    /// Full transaction ID in Zebra RPC display byte order.
    pub intent_txid: [u8; 32],
    pub intent_record: Vec<u8>,
    pub fill_record: Vec<u8>,
    pub payout_zat: u64,
    pub expiry_height: u32,
}

pub fn encode_intent_record(
    ticker: &str,
    amount: &str,
    nonce: &str,
    price_catemoto: &str,
    expiry_height: u32,
) -> Result<Vec<u8>, String> {
    encode_intent_record_for_network(1, ticker, amount, nonce, price_catemoto, expiry_height)
}

pub fn encode_intent_record_for_network(
    network_tag: u8,
    ticker: &str,
    amount: &str,
    nonce: &str,
    price_catemoto: &str,
    expiry_height: u32,
) -> Result<Vec<u8>, String> {
    fn decimal<T: std::str::FromStr>(text: &str) -> Result<T, String> {
        if text.is_empty()
            || text.len() > 1 && text.starts_with('0')
            || !text.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err("noncanonical integer".into());
        }
        text.parse().map_err(|_| "integer out of range".into())
    }
    if !matches!(network_tag, 1 | 2 | 3)
        || ticker.is_empty()
        || ticker.len() > 8
        || !ticker.bytes().all(|byte| byte.is_ascii_uppercase())
        || expiry_height == 0
    {
        return Err("invalid intent ticker or expiry".into());
    }
    let amount: u128 = decimal(amount)?;
    let nonce: u64 = decimal(nonce)?;
    let price: u64 = decimal(price_catemoto)?;
    if amount == 0 || price == 0 {
        return Err("intent amount and price must be positive".into());
    }
    let mut record = Vec::with_capacity(51);
    record.extend_from_slice(b"CATS");
    record.extend_from_slice(&[2, 1, network_tag]);
    record.extend_from_slice(ticker.as_bytes());
    record.resize(15, 0);
    record.extend_from_slice(&amount.to_be_bytes());
    record.extend_from_slice(&nonce.to_be_bytes());
    record.extend_from_slice(&price.to_be_bytes());
    record.extend_from_slice(&expiry_height.to_be_bytes());
    Ok(record)
}

fn branch_for_network(network_tag: u8) -> Result<BranchId, String> {
    match network_tag {
        1 => Ok(BranchId::Catecash),
        2 => Ok(BranchId::CatecashTestnet),
        3 => Ok(BranchId::CatecashMainnet),
        _ => Err("unsupported Catecash network".into()),
    }
}

fn key_for(coin: &Coin) -> Result<PublicKey, String> {
    PublicKey::from_slice(&coin.pubkey).map_err(|_| "invalid compressed public key".into())
}
fn amount(n: u64) -> Result<Zatoshis, String> {
    Zatoshis::from_u64(n).map_err(|_| "CATE amount out of range".into())
}
fn sale_price(record: &[u8], expiry: u32) -> Result<u64, String> {
    if record.len() != 51
        || &record[..4] != b"CATS"
        || record[4..7] != [1, 1, 1]
        || record[47..51] != expiry.to_be_bytes()
        || expiry == 0
    {
        return Err("invalid Devnet CATS sale record".into());
    }
    let ticker = &record[7..15];
    let len = ticker.iter().position(|b| *b == 0).unwrap_or(8);
    if len == 0
        || ticker[..len].iter().any(|b| !b.is_ascii_uppercase())
        || ticker[len..].iter().any(|b| *b != 0)
        || record[15..31].iter().all(|b| *b == 0)
    {
        return Err("invalid ticker or token amount".into());
    }
    let price = u64::from_be_bytes(record[39..47].try_into().unwrap());
    if price == 0 {
        return Err("zero sale price".into());
    }
    Ok(price)
}

fn intent_terms(record: &[u8]) -> Result<(u64, u32, u8), String> {
    if record.len() != 51
        || &record[..4] != b"CATS"
        || record[4..6] != [2, 1]
        || !matches!(record[6], 1 | 2 | 3)
    {
        return Err("invalid intent record".into());
    }
    let ticker = &record[7..15];
    let len = ticker.iter().position(|b| *b == 0).unwrap_or(8);
    if len == 0
        || ticker[..len].iter().any(|b| !b.is_ascii_uppercase())
        || ticker[len..].iter().any(|b| *b != 0)
        || record[15..31].iter().all(|b| *b == 0)
    {
        return Err("invalid intent ticker or token amount".into());
    }
    let price = u64::from_be_bytes(record[39..47].try_into().unwrap());
    let expiry = u32::from_be_bytes(record[47..51].try_into().unwrap());
    if price == 0 || expiry == 0 {
        return Err("invalid intent price or expiry".into());
    }
    Ok((price, expiry, record[6]))
}

fn intent_fill_record(display_txid: [u8; 32], network_tag: u8) -> Vec<u8> {
    let mut record = Vec::with_capacity(43);
    record.extend_from_slice(b"CATS");
    record.extend_from_slice(&[2, 2, network_tag]);
    record.extend_from_slice(&display_txid);
    record.extend_from_slice(&1u32.to_be_bytes());
    record
}
fn unsigned(
    branch: BranchId,
    coins: &[Coin],
    seller: &PublicKey,
    payout: u64,
    record: &[u8],
    expiry: u32,
    change: Option<(&PublicKey, u64)>,
) -> Result<
    (
        Bundle<zcash_transparent::builder::Unauthorized>,
        PrecomputedSighashData<Unauthorized>,
    ),
    String,
> {
    let mut builder = TransparentBuilder::empty();
    for coin in coins {
        let pubkey = key_for(coin)?;
        let address = TransparentAddress::from_pubkey(&pubkey);
        let script: Script = address.script().into();
        builder
            .add_p2pkh_input(
                pubkey,
                OutPoint::new(coin.txid, coin.vout),
                TxOut::new(amount(coin.value_zat)?, script),
            )
            .map_err(|_| "invalid funding outpoint")?;
    }
    builder
        .add_output(&TransparentAddress::from_pubkey(seller), amount(payout)?)
        .map_err(|_| "invalid seller payout")?;
    builder
        .add_null_data_output(record)
        .map_err(|_| "invalid sale carrier")?;
    if let Some((pubkey, value)) = change {
        builder
            .add_output(&TransparentAddress::from_pubkey(pubkey), amount(value)?)
            .map_err(|_| "invalid buyer change")?;
    }
    let bundle = builder.build().ok_or("empty transaction")?;
    let tx = TransactionData::<Unauthorized>::from_parts_v6(
        branch,
        0,
        BlockHeight::from_u32(expiry),
        Some(bundle.clone()),
        None,
        None,
        None,
    );
    let digests = PrecomputedSighashData::new_zip244(tx).map_err(|_| "V6 required")?;
    Ok((bundle, digests))
}

fn unsigned_intent(
    branch: BranchId,
    source: &Coin,
    seller: &PublicKey,
    record: &[u8],
    anchor_zat: u64,
    change_zat: u64,
    tx_expiry: u32,
) -> Result<
    (
        Bundle<zcash_transparent::builder::Unauthorized>,
        PrecomputedSighashData<Unauthorized>,
    ),
    String,
> {
    let mut builder = TransparentBuilder::empty();
    let script: Script = TransparentAddress::from_pubkey(seller).script().into();
    builder
        .add_p2pkh_input(
            *seller,
            OutPoint::new(source.txid, source.vout),
            TxOut::new(amount(source.value_zat)?, script),
        )
        .map_err(|_| "invalid intent funding outpoint")?;
    builder
        .add_null_data_output(record)
        .map_err(|_| "invalid intent carrier")?;
    builder
        .add_output(
            &TransparentAddress::from_pubkey(seller),
            amount(anchor_zat)?,
        )
        .map_err(|_| "invalid intent anchor")?;
    if change_zat > 0 {
        builder
            .add_output(
                &TransparentAddress::from_pubkey(seller),
                amount(change_zat)?,
            )
            .map_err(|_| "invalid intent change")?;
    }
    let bundle = builder.build().ok_or("empty intent transaction")?;
    let tx = TransactionData::<Unauthorized>::from_parts_v6(
        branch,
        0,
        BlockHeight::from_u32(tx_expiry),
        Some(bundle.clone()),
        None,
        None,
        None,
    );
    let hashes = PrecomputedSighashData::new_zip244(tx).map_err(|_| "V6 required")?;
    Ok((bundle, hashes))
}

/// Split one confirmed seller UTXO into buyer funding and seller change on Devnet.
pub fn fund_buyer(
    source: Coin,
    secret: &SecretKey,
    buyer_pubkey: &[u8],
    buyer_zat: u64,
    fee_zat: u64,
    tip_height: u32,
) -> Result<Vec<u8>, String> {
    fund_buyer_for_network(
        1,
        source,
        secret,
        buyer_pubkey,
        buyer_zat,
        fee_zat,
        tip_height,
    )
}

pub fn fund_buyer_for_network(
    network_tag: u8,
    mut source: Coin,
    secret: &SecretKey,
    buyer_pubkey: &[u8],
    buyer_zat: u64,
    fee_zat: u64,
    tip_height: u32,
) -> Result<Vec<u8>, String> {
    let branch = branch_for_network(network_tag)?;
    let seller = PublicKey::from_secret_key(secret);
    let buyer = PublicKey::from_slice(buyer_pubkey).map_err(|_| "invalid buyer public key")?;
    if key_for(&source)? != seller || seller == buyer {
        return Err("funding source or buyer key mismatch".into());
    }
    if tip_height == 0 || buyer_zat < 1_000 || fee_zat == 0 {
        return Err("invalid funding height, amount, or fee".into());
    }
    let change = source
        .value_zat
        .checked_sub(buyer_zat)
        .and_then(|value| value.checked_sub(fee_zat))
        .ok_or("funding shortfall")?;
    if change < 1_000 {
        return Err("funding change below minimum".into());
    }
    let mut builder = TransparentBuilder::empty();
    let script: Script = TransparentAddress::from_pubkey(&seller).script().into();
    builder
        .add_p2pkh_input(
            seller,
            OutPoint::new(source.txid, source.vout),
            TxOut::new(amount(source.value_zat)?, script),
        )
        .map_err(|_| "invalid funding outpoint")?;
    builder
        .add_output(&TransparentAddress::from_pubkey(&buyer), amount(buyer_zat)?)
        .map_err(|_| "invalid buyer funding output")?;
    builder
        .add_output(&TransparentAddress::from_pubkey(&seller), amount(change)?)
        .map_err(|_| "invalid seller change output")?;
    let bundle = builder.build().ok_or("empty funding transaction")?;
    let expiry = tip_height.saturating_add(120);
    let tx = TransactionData::<Unauthorized>::from_parts_v6(
        branch,
        0,
        BlockHeight::from_u32(expiry),
        Some(bundle.clone()),
        None,
        None,
        None,
    );
    let hashes = PrecomputedSighashData::new_zip244(tx).map_err(|_| "V6 required")?;
    source.script_sig = sign(
        secret,
        digest(&bundle, &hashes, &[source.clone()], 0, SighashType::ALL)?,
        0x01,
    );
    let signed_bundle = Bundle {
        vin: vec![TxIn::from_parts(
            bundle.vin[0].prevout().clone(),
            Script(Code(source.script_sig)),
            bundle.vin[0].sequence(),
        )],
        vout: bundle.vout,
        authorization: TransparentAuthorized,
    };
    let tx = TransactionData::<TxAuthorized>::from_parts_v6(
        branch,
        0,
        BlockHeight::from_u32(expiry),
        Some(signed_bundle),
        None,
        None,
        None,
    )
    .freeze()
    .map_err(|_| "funding serialization failed")?;
    let mut raw = Vec::new();
    tx.write(&mut raw)
        .map_err(|_| "funding serialization failed")?;
    Ok(raw)
}

fn digest(
    bundle: &Bundle<zcash_transparent::builder::Unauthorized>,
    hashes: &PrecomputedSighashData<Unauthorized>,
    coins: &[Coin],
    index: usize,
    hash_type: SighashType,
) -> Result<[u8; 32], String> {
    let pubkey = key_for(&coins[index])?;
    let script: Script = TransparentAddress::from_pubkey(&pubkey).script().into();
    let signable = TransparentSignableInput::from_parts(
        bundle,
        hash_type,
        index,
        &script,
        &script,
        amount(coins[index].value_zat)?,
    )
    .map_err(|_| "invalid input index")?;
    Ok(*hashes
        .signature_hash(&SignableInput::Transparent(signable))
        .as_ref())
}
fn sign(secret: &SecretKey, digest: [u8; 32], hash_type: u8) -> Vec<u8> {
    let signature = secp256k1::ecdsa::sign(Message::from_digest(digest), secret);
    let mut der = signature.serialize_der().to_vec();
    der.push(hash_type);
    let pubkey = PublicKey::from_secret_key(secret).serialize();
    let mut script = Vec::with_capacity(2 + der.len() + pubkey.len());
    script.push(der.len() as u8);
    script.extend(der);
    script.push(pubkey.len() as u8);
    script.extend(pubkey);
    script
}
fn verify(coin: &Coin, digest: [u8; 32], hash_type: u8) -> Result<(), String> {
    let script = &coin.script_sig;
    let len = *script.first().ok_or("missing signature")? as usize;
    if len < 9
        || script.len() != len + 35
        || script[len] != hash_type
        || script[len + 1] != 33
        || &script[len + 2..] != coin.pubkey.as_slice()
    {
        return Err("wrong scriptSig shape".into());
    }
    let sig = secp256k1::ecdsa::Signature::from_der(&script[1..len])
        .map_err(|_| "invalid DER signature")?;
    let pubkey = key_for(coin)?;
    secp256k1::ecdsa::verify(&sig, Message::from_digest(digest), &pubkey)
        .map_err(|_| "signature does not commit to transaction terms".into())
}

/// Build a seller-signed intent transaction. The caller must verify that the
/// source outpoint is confirmed, unspent, and has the supplied chain value.
pub fn build_intent(
    source: Coin,
    secret: &SecretKey,
    record: Vec<u8>,
    tip_height: u32,
    anchor_zat: u64,
    fee_zat: u64,
) -> Result<Vec<u8>, String> {
    build_intent_for_network(1, source, secret, record, tip_height, anchor_zat, fee_zat)
}

pub fn build_intent_for_network(
    network_tag: u8,
    mut source: Coin,
    secret: &SecretKey,
    record: Vec<u8>,
    tip_height: u32,
    anchor_zat: u64,
    fee_zat: u64,
) -> Result<Vec<u8>, String> {
    let branch = branch_for_network(network_tag)?;
    let (_, intent_expiry, record_tag) = intent_terms(&record)?;
    if record_tag != network_tag {
        return Err("wrong intent network".into());
    }
    if tip_height == 0 || tip_height >= intent_expiry || fee_zat == 0 || anchor_zat < 1_000 {
        return Err("invalid intent height, anchor, or fee".into());
    }
    let seller = PublicKey::from_secret_key(secret);
    if key_for(&source)? != seller {
        return Err("intent source key mismatch".into());
    }
    let required = anchor_zat
        .checked_add(fee_zat)
        .ok_or("intent amount overflow")?;
    if source.value_zat < required {
        return Err("intent funding shortfall".into());
    }
    let change = source.value_zat - required;
    if change > 0 && change < 1_000 {
        return Err("intent change below minimum".into());
    }
    let tx_expiry = tip_height.saturating_add(120).min(intent_expiry);
    let (bundle, hashes) = unsigned_intent(
        branch, &source, &seller, &record, anchor_zat, change, tx_expiry,
    )?;
    source.script_sig = sign(
        secret,
        digest(&bundle, &hashes, &[source.clone()], 0, SighashType::ALL)?,
        0x01,
    );
    let signed_bundle = Bundle {
        vin: vec![TxIn::from_parts(
            bundle.vin[0].prevout().clone(),
            Script(Code(source.script_sig)),
            bundle.vin[0].sequence(),
        )],
        vout: bundle.vout,
        authorization: TransparentAuthorized,
    };
    let tx = TransactionData::<TxAuthorized>::from_parts_v6(
        branch,
        0,
        BlockHeight::from_u32(tx_expiry),
        Some(signed_bundle),
        None,
        None,
        None,
    )
    .freeze()
    .map_err(|_| "intent serialization failed")?;
    let mut raw = Vec::new();
    tx.write(&mut raw)
        .map_err(|_| "intent serialization failed")?;
    Ok(raw)
}

/// Partially sign a fill only after a local caller has verified the accepted
/// intent against the current Devnet relay and chain tip. Input 0 is the
/// seller-owned anchor created at output 1 of that exact intent transaction.
pub fn seller_sign_intent_fill(
    seller: [Coin; 2],
    secret: &SecretKey,
    intent_record: Vec<u8>,
    intent_txid: [u8; 32],
) -> Result<SignedIntentOffer, String> {
    seller_sign_intent_fill_for_network(1, seller, secret, intent_record, intent_txid)
}

pub fn seller_sign_intent_fill_for_network(
    network_tag: u8,
    mut seller: [Coin; 2],
    secret: &SecretKey,
    intent_record: Vec<u8>,
    intent_txid: [u8; 32],
) -> Result<SignedIntentOffer, String> {
    let branch = branch_for_network(network_tag)?;
    let (price, expiry, record_tag) = intent_terms(&intent_record)?;
    if record_tag != network_tag {
        return Err("wrong intent network".into());
    }
    let pubkey = PublicKey::from_secret_key(secret);
    let mut internal_txid = intent_txid;
    internal_txid.reverse();
    if seller[0].txid != internal_txid
        || seller[0].vout != 1
        || seller
            .iter()
            .any(|c| key_for(c).ok() != Some(pubkey) || c.value_zat == 0)
        || (seller[0].txid == seller[1].txid && seller[0].vout == seller[1].vout)
    {
        return Err("seller must spend the accepted intent anchor first".into());
    }
    let payout = seller[0]
        .value_zat
        .checked_add(seller[1].value_zat)
        .and_then(|n| n.checked_add(price))
        .ok_or("intent payout overflow")?;
    amount(payout)?;
    let fill_record = intent_fill_record(intent_txid, network_tag);
    let (bundle, hashes) = unsigned(branch, &seller, &pubkey, payout, &fill_record, expiry, None)?;
    for i in 0..2 {
        seller[i].script_sig = sign(
            secret,
            digest(
                &bundle,
                &hashes,
                &seller,
                i,
                SighashType::SINGLE_ANYONECANPAY,
            )?,
            0x83,
        );
    }
    Ok(SignedIntentOffer {
        seller,
        intent_txid,
        intent_record,
        fill_record,
        payout_zat: payout,
        expiry_height: expiry,
    })
}

pub fn verify_intent_offer(offer: &SignedIntentOffer) -> Result<(), String> {
    verify_intent_offer_for_network(1, offer)
}

pub fn verify_intent_offer_for_network(
    network_tag: u8,
    offer: &SignedIntentOffer,
) -> Result<(), String> {
    let branch = branch_for_network(network_tag)?;
    let (price, expiry, record_tag) = intent_terms(&offer.intent_record)?;
    if record_tag != network_tag {
        return Err("wrong intent network".into());
    }
    if expiry != offer.expiry_height
        || offer.fill_record != intent_fill_record(offer.intent_txid, network_tag)
    {
        return Err("intent offer terms changed".into());
    }
    let pubkey = key_for(&offer.seller[0])?;
    if key_for(&offer.seller[1])? != pubkey
        || offer.seller.iter().any(|c| c.value_zat == 0)
        || (offer.seller[0].txid == offer.seller[1].txid
            && offer.seller[0].vout == offer.seller[1].vout)
    {
        return Err("invalid intent seller inputs".into());
    }
    let mut internal_txid = offer.intent_txid;
    internal_txid.reverse();
    if offer.seller[0].txid != internal_txid
        || offer.seller[0].vout != 1
        || offer.seller[0]
            .value_zat
            .checked_add(offer.seller[1].value_zat)
            .and_then(|n| n.checked_add(price))
            != Some(offer.payout_zat)
    {
        return Err("intent anchor or payout changed".into());
    }
    let (bundle, hashes) = unsigned(
        branch,
        &offer.seller,
        &pubkey,
        offer.payout_zat,
        &offer.fill_record,
        expiry,
        None,
    )?;
    for i in 0..2 {
        verify(
            &offer.seller[i],
            digest(
                &bundle,
                &hashes,
                &offer.seller,
                i,
                SighashType::SINGLE_ANYONECANPAY,
            )?,
            0x83,
        )?;
    }
    Ok(())
}

pub fn seller_sign(
    mut seller: [Coin; 2],
    secret: &SecretKey,
    record: Vec<u8>,
    expiry: u32,
) -> Result<SignedOffer, String> {
    let price = sale_price(&record, expiry)?;
    let pubkey = PublicKey::from_secret_key(secret);
    if seller
        .iter()
        .any(|c| key_for(c).ok() != Some(pubkey) || c.value_zat == 0)
        || (seller[0].txid == seller[1].txid && seller[0].vout == seller[1].vout)
    {
        return Err("seller must own two distinct P2PKH outpoints".into());
    }
    let payout = seller[0]
        .value_zat
        .checked_add(seller[1].value_zat)
        .and_then(|n| n.checked_add(price))
        .ok_or("payout overflow")?;
    amount(payout)?;
    let (bundle, hashes) = unsigned(
        BranchId::Catecash,
        &seller,
        &pubkey,
        payout,
        &record,
        expiry,
        None,
    )?;
    for i in 0..2 {
        seller[i].script_sig = sign(
            secret,
            digest(
                &bundle,
                &hashes,
                &seller,
                i,
                SighashType::SINGLE_ANYONECANPAY,
            )?,
            0x83,
        );
    }
    Ok(SignedOffer {
        seller,
        sale_record: record,
        payout_zat: payout,
        expiry_height: expiry,
    })
}

/// Buyer imports an offer, adds one funding input and optional change, and signs
/// the final transaction. `fee_zat` is paid by the buyer. The buyer is the token
/// recipient because the relay derives it from final input index 2.
pub fn buyer_fill(
    offer: &SignedOffer,
    buyer: Coin,
    secret: &SecretKey,
    fee_zat: u64,
) -> Result<Vec<u8>, String> {
    verify_offer(offer)?;
    let price = sale_price(&offer.sale_record, offer.expiry_height)?;
    complete_fill(
        BranchId::Catecash,
        &offer.seller,
        &offer.sale_record,
        offer.payout_zat,
        offer.expiry_height,
        price,
        buyer,
        secret,
        fee_zat,
    )
}

pub fn buyer_fill_intent(
    offer: &SignedIntentOffer,
    buyer: Coin,
    secret: &SecretKey,
    fee_zat: u64,
) -> Result<Vec<u8>, String> {
    buyer_fill_intent_for_network(1, offer, buyer, secret, fee_zat)
}

pub fn buyer_fill_intent_for_network(
    network_tag: u8,
    offer: &SignedIntentOffer,
    buyer: Coin,
    secret: &SecretKey,
    fee_zat: u64,
) -> Result<Vec<u8>, String> {
    let branch = branch_for_network(network_tag)?;
    verify_intent_offer_for_network(network_tag, offer)?;
    let (price, expiry, _) = intent_terms(&offer.intent_record)?;
    complete_fill(
        branch,
        &offer.seller,
        &offer.fill_record,
        offer.payout_zat,
        expiry,
        price,
        buyer,
        secret,
        fee_zat,
    )
}

fn complete_fill(
    branch: BranchId,
    seller: &[Coin; 2],
    record: &[u8],
    payout_zat: u64,
    expiry_height: u32,
    price: u64,
    mut buyer: Coin,
    secret: &SecretKey,
    fee_zat: u64,
) -> Result<Vec<u8>, String> {
    let seller_pub = key_for(&seller[0])?;
    if key_for(&seller[1])? != seller_pub
        || buyer.pubkey != PublicKey::from_secret_key(secret).serialize()
        || (seller[0].txid == seller[1].txid && seller[0].vout == seller[1].vout)
        || seller
            .iter()
            .any(|c| c.txid == buyer.txid && c.vout == buyer.vout)
        || buyer.value_zat
            < price
                .checked_add(fee_zat)
                .ok_or("price plus fee overflow")?
    {
        return Err("invalid buyer or funding".into());
    }
    let expected = seller[0]
        .value_zat
        .checked_add(seller[1].value_zat)
        .and_then(|n| n.checked_add(price))
        .ok_or("payout overflow")?;
    if expected != payout_zat {
        return Err("seller payout changed".into());
    }
    let change = buyer.value_zat - price - fee_zat;
    if fee_zat == 0 || (change > 0 && change < 1_000) {
        return Err("invalid fee or dust change".into());
    }
    let buyer_pub = key_for(&buyer)?;
    let mut coins = vec![seller[0].clone(), seller[1].clone(), buyer.clone()];
    let (bundle, hashes) = unsigned(
        branch,
        &coins,
        &seller_pub,
        payout_zat,
        record,
        expiry_height,
        (change > 0).then_some((&buyer_pub, change)),
    )?;
    for i in 0..2 {
        verify(
            &coins[i],
            digest(
                &bundle,
                &hashes,
                &coins,
                i,
                SighashType::SINGLE_ANYONECANPAY,
            )?,
            0x83,
        )?;
    }
    buyer.script_sig = sign(
        secret,
        digest(&bundle, &hashes, &coins, 2, SighashType::ALL)?,
        0x01,
    );
    coins[2] = buyer;
    let signed_bundle = Bundle {
        vin: bundle
            .vin
            .iter()
            .zip(&coins)
            .map(|(input, coin)| {
                TxIn::from_parts(
                    input.prevout().clone(),
                    Script(Code(coin.script_sig.clone())),
                    input.sequence(),
                )
            })
            .collect(),
        vout: bundle.vout,
        authorization: TransparentAuthorized,
    };
    let tx = TransactionData::<TxAuthorized>::from_parts_v6(
        branch,
        0,
        BlockHeight::from_u32(expiry_height),
        Some(signed_bundle),
        None,
        None,
        None,
    )
    .freeze()
    .map_err(|_| "transaction serialization failed")?;
    let mut raw = Vec::new();
    tx.write(&mut raw)
        .map_err(|_| "transaction serialization failed")?;
    Ok(raw)
}

/// Verify the posted seller signatures without requiring the seller's key.
pub fn verify_offer(offer: &SignedOffer) -> Result<(), String> {
    let price = sale_price(&offer.sale_record, offer.expiry_height)?;
    let seller = key_for(&offer.seller[0])?;
    if key_for(&offer.seller[1])? != seller
        || offer.seller.iter().any(|c| c.value_zat == 0)
        || (offer.seller[0].txid == offer.seller[1].txid
            && offer.seller[0].vout == offer.seller[1].vout)
        || offer.seller[0]
            .value_zat
            .checked_add(offer.seller[1].value_zat)
            .and_then(|v| v.checked_add(price))
            != Some(offer.payout_zat)
    {
        return Err("invalid seller inputs or payout".into());
    }
    let (bundle, hashes) = unsigned(
        BranchId::Catecash,
        &offer.seller,
        &seller,
        offer.payout_zat,
        &offer.sale_record,
        offer.expiry_height,
        None,
    )?;
    for i in 0..2 {
        verify(
            &offer.seller[i],
            digest(
                &bundle,
                &hashes,
                &offer.seller,
                i,
                SighashType::SINGLE_ANYONECANPAY,
            )?,
            0x83,
        )?;
    }
    Ok(())
}

/// Verify a complete Devnet transaction against the published offer and the
/// buyer's exact chain prevout, before handing it to node RPC for broadcast.
/// The caller must independently resolve every supplied prevout from the node.
pub fn verify_fill(offer: &SignedOffer, buyer: &Coin, raw: &[u8]) -> Result<(), String> {
    verify_offer(offer)?;
    let price = sale_price(&offer.sale_record, offer.expiry_height)?;
    verify_completed_fill(
        BranchId::Catecash,
        &offer.seller,
        &offer.sale_record,
        offer.payout_zat,
        offer.expiry_height,
        price,
        buyer,
        raw,
    )
}

pub fn verify_intent_fill(
    offer: &SignedIntentOffer,
    buyer: &Coin,
    raw: &[u8],
) -> Result<(), String> {
    verify_intent_fill_for_network(1, offer, buyer, raw)
}

pub fn verify_intent_fill_for_network(
    network_tag: u8,
    offer: &SignedIntentOffer,
    buyer: &Coin,
    raw: &[u8],
) -> Result<(), String> {
    let branch = branch_for_network(network_tag)?;
    verify_intent_offer_for_network(network_tag, offer)?;
    let (price, expiry, _) = intent_terms(&offer.intent_record)?;
    verify_completed_fill(
        branch,
        &offer.seller,
        &offer.fill_record,
        offer.payout_zat,
        expiry,
        price,
        buyer,
        raw,
    )
}

fn verify_completed_fill(
    branch: BranchId,
    seller: &[Coin; 2],
    record: &[u8],
    payout_zat: u64,
    expiry_height: u32,
    price: u64,
    buyer: &Coin,
    raw: &[u8],
) -> Result<(), String> {
    if raw.len() > 100_000 {
        return Err("transaction too large".into());
    }
    let mut reader = std::io::Cursor::new(raw);
    let tx = Transaction::read(&mut reader, branch).map_err(|_| "invalid Catecash transaction")?;
    if reader.position() as usize != raw.len() {
        return Err("trailing transaction bytes".into());
    }
    let data = tx.into_data();
    if data.version() != TxVersion::V6
        || data.consensus_branch_id() != branch
        || data.lock_time() != 0
        || u32::from(data.expiry_height()) != expiry_height
        || data.sprout_bundle().is_some()
        || data.sapling_bundle().is_some()
        || data.orchard_bundle().is_some()
        || data.ironwood_bundle().is_some()
    {
        return Err("wrong transaction domain or bundle".into());
    }
    let actual = data
        .transparent_bundle()
        .ok_or("missing transparent bundle")?;
    if actual.vin.len() != 3 || !(actual.vout.len() == 2 || actual.vout.len() == 3) {
        return Err("unexpected input or output count".into());
    }
    let mut coins = vec![seller[0].clone(), seller[1].clone(), buyer.clone()];
    if coins.iter().any(|c| c.value_zat == 0)
        || coins[0].pubkey != coins[1].pubkey
        || coins[0].txid == coins[2].txid && coins[0].vout == coins[2].vout
        || coins[1].txid == coins[2].txid && coins[1].vout == coins[2].vout
    {
        return Err("invalid funding outpoint".into());
    }
    for (i, coin) in coins.iter_mut().enumerate() {
        if actual.vin[i].prevout() != &OutPoint::new(coin.txid, coin.vout) {
            return Err("outpoint changed".into());
        }
        coin.script_sig = actual.vin[i].script_sig().0.0.clone();
        if actual.vin[i].sequence() != u32::MAX {
            return Err("sequence changed".into());
        }
    }
    let change = if actual.vout.len() == 3 {
        actual.vout[2].value().into_u64()
    } else {
        0
    };
    if buyer.value_zat < price.checked_add(change).ok_or("amount overflow")? {
        return Err("buyer funding shortfall".into());
    }
    let fee = buyer.value_zat - price - change;
    if fee == 0 {
        return Err("zero transaction fee".into());
    }
    let seller_pub = key_for(&coins[0])?;
    let buyer_pub = key_for(&coins[2])?;
    let (bundle, hashes) = unsigned(
        branch,
        &coins,
        &seller_pub,
        payout_zat,
        record,
        expiry_height,
        (change > 0).then_some((&buyer_pub, change)),
    )?;
    if actual.vout != bundle.vout {
        return Err("signed outputs changed".into());
    }
    for (i, typ, byte) in [
        (0, SighashType::SINGLE_ANYONECANPAY, 0x83),
        (1, SighashType::SINGLE_ANYONECANPAY, 0x83),
        (2, SighashType::ALL, 0x01),
    ] {
        verify(&coins[i], digest(&bundle, &hashes, &coins, i, typ)?, byte)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn rust_intent_encoder_matches_dex_wire_record() {
        let record =
            super::encode_intent_record("CAT", "1", "2", "3000", 500).expect("valid intent terms");
        assert_eq!(
            hex::encode(record),
            "4341545302010143415400000000000000000000000000000000000000000100000000000000020000000000000bb8000001f4"
        );
        assert!(super::encode_intent_record("CAT", "01", "2", "3000", 500).is_err());
        assert!(super::encode_intent_record("CAT", "1", "2", "0", 500).is_err());
        let testnet = super::encode_intent_record_for_network(2, "CAT", "1", "2", "3000", 500)
            .expect("valid Testnet intent terms");
        assert_eq!(&testnet[..7], b"CATS\x02\x01\x02");
        assert_eq!(super::intent_terms(&testnet).unwrap(), (3000, 500, 2));
        assert_eq!(
            &super::intent_fill_record([0xab; 32], 2)[..7],
            b"CATS\x02\x02\x02"
        );
        let mainnet = super::encode_intent_record_for_network(3, "CAT", "1", "2", "3000", 500)
            .expect("valid Mainnet intent terms");
        assert_eq!(&mainnet[..7], b"CATS\x02\x01\x03");
        assert_eq!(super::intent_terms(&mainnet).unwrap(), (3000, 500, 3));
        assert!(super::encode_intent_record_for_network(4, "CAT", "1", "2", "3000", 500).is_err());
    }
    use super::*;
    use zcash_primitives::transaction::Transaction;

    fn coin(seed: u8, key: &SecretKey, vout: u32, value: u64) -> Coin {
        Coin {
            txid: [seed; 32],
            vout,
            value_zat: value,
            pubkey: PublicKey::from_secret_key(key).serialize().to_vec(),
            script_sig: vec![],
        }
    }
    fn sale() -> Vec<u8> {
        let mut r = vec![0; 51];
        r[..4].copy_from_slice(b"CATS");
        r[4..7].copy_from_slice(&[1, 1, 1]);
        r[7..11].copy_from_slice(b"CATE");
        r[30] = 10; // positive token amount
        r[39..47].copy_from_slice(&1_000u64.to_be_bytes());
        r[47..51].copy_from_slice(&100u32.to_be_bytes());
        r
    }
    fn intent() -> Vec<u8> {
        let mut r = vec![0; 51];
        r[..4].copy_from_slice(b"CATS");
        r[4..7].copy_from_slice(&[2, 1, 1]);
        r[7..11].copy_from_slice(b"SALE");
        r[30] = 100;
        r[39..47].copy_from_slice(&1_000u64.to_be_bytes());
        r[47..51].copy_from_slice(&100u32.to_be_bytes());
        r
    }
    #[test]
    fn buyer_funding_has_exact_outputs_and_valid_signature() {
        let seller = SecretKey::from_secret_bytes([4; 32]).unwrap();
        let buyer = SecretKey::from_secret_bytes([5; 32]).unwrap();
        let source = coin(20, &seller, 0, 100_000);
        let buyer_pub = PublicKey::from_secret_key(&buyer).serialize();
        let raw = fund_buyer(source.clone(), &seller, &buyer_pub, 30_000, 5_000, 50).unwrap();
        let tx = Transaction::read(raw.as_slice(), BranchId::Catecash).unwrap();
        let bundle = tx.transparent_bundle().unwrap();
        assert_eq!(bundle.vin.len(), 1);
        assert_eq!(bundle.vin[0].prevout(), &OutPoint::new(source.txid, 0));
        assert_eq!(bundle.vout.len(), 2);
        assert_eq!(bundle.vout[0].value().into_u64(), 30_000);
        assert_eq!(bundle.vout[1].value().into_u64(), 65_000);
        assert_eq!(
            bundle.vout[0].script_pubkey(),
            &TransparentAddress::from_pubkey(&PublicKey::from_secret_key(&buyer))
                .script()
                .into()
        );
        assert_eq!(
            bundle.vout[1].script_pubkey(),
            &TransparentAddress::from_pubkey(&PublicKey::from_secret_key(&seller))
                .script()
                .into()
        );
        let mut signed = source.clone();
        signed.script_sig = bundle.vin[0].script_sig().0.0.clone();
        let mut builder = TransparentBuilder::empty();
        builder
            .add_p2pkh_input(
                PublicKey::from_secret_key(&seller),
                OutPoint::new(source.txid, 0),
                TxOut::new(
                    amount(source.value_zat).unwrap(),
                    TransparentAddress::from_pubkey(&PublicKey::from_secret_key(&seller))
                        .script()
                        .into(),
                ),
            )
            .unwrap();
        builder
            .add_output(
                &TransparentAddress::from_pubkey(&PublicKey::from_secret_key(&buyer)),
                amount(30_000).unwrap(),
            )
            .unwrap();
        builder
            .add_output(
                &TransparentAddress::from_pubkey(&PublicKey::from_secret_key(&seller)),
                amount(65_000).unwrap(),
            )
            .unwrap();
        let unsigned = builder.build().unwrap();
        let hashes =
            PrecomputedSighashData::new_zip244(TransactionData::<Unauthorized>::from_parts_v6(
                BranchId::Catecash,
                0,
                BlockHeight::from_u32(170),
                Some(unsigned.clone()),
                None,
                None,
                None,
            ))
            .unwrap();
        verify(
            &signed,
            digest(&unsigned, &hashes, &[source], 0, SighashType::ALL).unwrap(),
            0x01,
        )
        .unwrap();
    }
    #[test]
    fn testnet_funding_and_intent_use_testnet_consensus_branch() {
        let seller = SecretKey::from_secret_bytes([4; 32]).unwrap();
        let buyer = SecretKey::from_secret_bytes([5; 32]).unwrap();
        let source = coin(20, &seller, 0, 100_000);
        let buyer_pub = PublicKey::from_secret_key(&buyer).serialize();
        let funded =
            fund_buyer_for_network(2, source.clone(), &seller, &buyer_pub, 30_000, 5_000, 50)
                .unwrap();
        let funding_tx = Transaction::read(funded.as_slice(), BranchId::CatecashTestnet).unwrap();
        assert_eq!(funding_tx.consensus_branch_id(), BranchId::CatecashTestnet);
        let mainnet_funded =
            fund_buyer_for_network(3, source.clone(), &seller, &buyer_pub, 30_000, 5_000, 50)
                .unwrap();
        let mainnet_funding =
            Transaction::read(mainnet_funded.as_slice(), BranchId::CatecashMainnet).unwrap();
        assert_eq!(
            mainnet_funding.consensus_branch_id(),
            BranchId::CatecashMainnet
        );

        let record = encode_intent_record_for_network(2, "SALE", "100", "0", "1000", 100).unwrap();
        let raw =
            build_intent_for_network(2, source.clone(), &seller, record.clone(), 50, 2_000, 5_000)
                .unwrap();
        let intent_tx = Transaction::read(raw.as_slice(), BranchId::CatecashTestnet).unwrap();
        assert_eq!(intent_tx.consensus_branch_id(), BranchId::CatecashTestnet);
        assert!(build_intent_for_network(1, source, &seller, record, 50, 2_000, 5_000).is_err());

        let mainnet_record =
            encode_intent_record_for_network(3, "SALE", "100", "0", "1000", 100).unwrap();
        let mainnet_raw = build_intent_for_network(
            3,
            coin(20, &seller, 0, 100_000),
            &seller,
            mainnet_record,
            50,
            2_000,
            5_000,
        )
        .unwrap();
        let mainnet_intent =
            Transaction::read(mainnet_raw.as_slice(), BranchId::CatecashMainnet).unwrap();
        assert_eq!(
            mainnet_intent.consensus_branch_id(),
            BranchId::CatecashMainnet
        );
    }
    #[test]
    fn intent_transaction_signs_carrier_anchor_and_change() {
        let key = SecretKey::from_secret_bytes([4; 32]).unwrap();
        let source = coin(20, &key, 0, 100_000);
        let raw = build_intent(source.clone(), &key, intent(), 50, 2_000, 5_000).unwrap();
        let tx = Transaction::read(raw.as_slice(), BranchId::Catecash).unwrap();
        let transparent = tx.transparent_bundle().unwrap();
        assert_eq!(transparent.vin.len(), 1);
        assert_eq!(transparent.vout.len(), 3);
        assert_eq!(transparent.vout[0].value().into_u64(), 0);
        assert_eq!(&transparent.vout[0].script_pubkey().0.0[2..6], b"CATS");
        assert_eq!(transparent.vout[1].value().into_u64(), 2_000);
        assert_eq!(transparent.vout[2].value().into_u64(), 93_000);
        let pubkey = PublicKey::from_secret_key(&key);
        let (bundle, hashes) = unsigned_intent(
            BranchId::Catecash,
            &source,
            &pubkey,
            &intent(),
            2_000,
            93_000,
            100,
        )
        .unwrap();
        let mut signed = source.clone();
        signed.script_sig = transparent.vin[0].script_sig().0.0.clone();
        verify(
            &signed,
            digest(&bundle, &hashes, &[source], 0, SighashType::ALL).unwrap(),
            0x01,
        )
        .unwrap();
        assert!(build_intent(coin(21, &key, 0, 6_000), &key, intent(), 50, 2_000, 5_000).is_err());
        assert!(
            build_intent(
                coin(21, &key, 0, 100_000),
                &key,
                intent(),
                100,
                2_000,
                5_000
            )
            .is_err()
        );
    }
    #[test]
    fn intent_offer_requires_anchor_and_commits_to_fill_record() {
        let key = SecretKey::from_secret_bytes([5; 32]).unwrap();
        let buyer_key = SecretKey::from_secret_bytes([6; 32]).unwrap();
        let display_txid: [u8; 32] = std::array::from_fn(|i| i as u8);
        let mut internal_txid = display_txid;
        internal_txid.reverse();
        let mut anchor = coin(0, &key, 1, 2_000);
        anchor.txid = internal_txid;
        let second = coin(22, &key, 0, 3_000);
        let offer = seller_sign_intent_fill([anchor.clone(), second], &key, intent(), display_txid)
            .unwrap();
        verify_intent_offer(&offer).unwrap();
        assert_eq!(offer.payout_zat, 6_000);
        assert_eq!(&offer.fill_record[..7], b"CATS\x02\x02\x01");
        assert_eq!(&offer.fill_record[7..39], display_txid);
        assert_eq!(&offer.fill_record[39..43], &1u32.to_be_bytes());
        let buyer = coin(23, &buyer_key, 0, 10_000);
        let raw = buyer_fill_intent(&offer, buyer.clone(), &buyer_key, 1_000).unwrap();
        verify_intent_fill(&offer, &buyer, &raw).unwrap();
        let mut changed_raw = raw.clone();
        changed_raw.push(0);
        assert!(verify_intent_fill(&offer, &buyer, &changed_raw).is_err());
        let mut changed_offer = offer.clone();
        changed_offer.intent_record[46] ^= 1;
        assert!(buyer_fill_intent(&changed_offer, buyer.clone(), &buyer_key, 1_000).is_err());
        let coins = vec![
            offer.seller[0].clone(),
            offer.seller[1].clone(),
            buyer.clone(),
        ];
        let pubkey = key_for(&offer.seller[0]).unwrap();
        let buyer_pub = key_for(&buyer).unwrap();
        let (bundle, hashes) = unsigned(
            BranchId::Catecash,
            &coins,
            &pubkey,
            offer.payout_zat,
            &offer.fill_record,
            offer.expiry_height,
            Some((&buyer_pub, 8_000)),
        )
        .unwrap();
        for i in 0..2 {
            verify(
                &offer.seller[i],
                digest(
                    &bundle,
                    &hashes,
                    &coins,
                    i,
                    SighashType::SINGLE_ANYONECANPAY,
                )
                .unwrap(),
                0x83,
            )
            .unwrap();
        }
        let mut wrong_anchor = anchor.clone();
        wrong_anchor.vout = 0;
        assert!(
            seller_sign_intent_fill(
                [wrong_anchor, coin(22, &key, 0, 3_000)],
                &key,
                intent(),
                display_txid
            )
            .is_err()
        );
        let mut changed = offer.clone();
        changed.fill_record[7] ^= 1;
        assert!(verify_intent_offer(&changed).is_err());
        let mut changed = offer.clone();
        changed.intent_record[46] ^= 1;
        assert!(verify_intent_offer(&changed).is_err());
    }
    #[test]
    fn intent_offer_and_buyer_fill_keep_the_network_tag() {
        let seller_key = SecretKey::from_secret_bytes([7; 32]).unwrap();
        let buyer_key = SecretKey::from_secret_bytes([8; 32]).unwrap();
        let display_txid = [0xabu8; 32];
        let mut internal_txid = display_txid;
        internal_txid.reverse();
        for (network_tag, branch) in [
            (2, BranchId::CatecashTestnet),
            (3, BranchId::CatecashMainnet),
        ] {
            let mut anchor = coin(0, &seller_key, 1, 2_000);
            anchor.txid = internal_txid;
            let record =
                encode_intent_record_for_network(network_tag, "SALE", "100", "0", "1000", 100)
                    .unwrap();
            let offer = seller_sign_intent_fill_for_network(
                network_tag,
                [anchor, coin(24, &seller_key, 0, 3_000)],
                &seller_key,
                record,
                display_txid,
            )
            .unwrap();
            assert_eq!(offer.fill_record[6], network_tag);
            verify_intent_offer_for_network(network_tag, &offer).unwrap();
            let buyer = coin(25, &buyer_key, 0, 10_000);
            let raw = buyer_fill_intent_for_network(
                network_tag,
                &offer,
                buyer.clone(),
                &buyer_key,
                1_000,
            )
            .unwrap();
            let tx = Transaction::read(raw.as_slice(), branch).unwrap();
            assert_eq!(tx.consensus_branch_id(), branch);
            verify_intent_fill_for_network(network_tag, &offer, &buyer, &raw).unwrap();
            assert!(verify_intent_offer(&offer).is_err());
            assert!(verify_intent_fill_for_network(1, &offer, &buyer, &raw).is_err());
            let mut wrong_tag = offer.clone();
            wrong_tag.fill_record[6] = 1;
            assert!(verify_intent_offer_for_network(network_tag, &wrong_tag).is_err());
        }
    }
    #[test]
    fn real_v6_offer_survives_buyer_funding_and_binds_terms() {
        let seller_key = SecretKey::from_secret_bytes([1; 32]).unwrap();
        let buyer_key = SecretKey::from_secret_bytes([2; 32]).unwrap();
        let offer = seller_sign(
            [
                coin(11, &seller_key, 0, 2000),
                coin(12, &seller_key, 1, 3000),
            ],
            &seller_key,
            sale(),
            100,
        )
        .unwrap();
        let exported = serde_json::to_string(&offer).unwrap();
        let imported: SignedOffer = serde_json::from_str(&exported).unwrap();
        verify_offer(&imported).unwrap();
        let buyer = coin(13, &buyer_key, 0, 10_000);
        let raw = buyer_fill(&imported, buyer.clone(), &buyer_key, 1000).unwrap();
        verify_fill(&imported, &buyer, &raw).unwrap();
        let tx = Transaction::read(raw.as_slice(), BranchId::Catecash).unwrap();
        let transparent = tx.transparent_bundle().unwrap();
        assert_eq!(transparent.vin.len(), 3);
        assert_eq!(transparent.vout.len(), 3);
        assert_eq!(transparent.vout[0].value().into_u64(), 6_000);

        // Recompute each V6 ZIP-244 digest from the final transaction shape.
        let coins = vec![
            imported.seller[0].clone(),
            imported.seller[1].clone(),
            buyer.clone(),
        ];
        let seller_pub = key_for(&coins[0]).unwrap();
        let buyer_pub = key_for(&buyer).unwrap();
        let (bundle, hashes) = unsigned(
            BranchId::Catecash,
            &coins,
            &seller_pub,
            imported.payout_zat,
            &imported.sale_record,
            100,
            Some((&buyer_pub, 8_000)),
        )
        .unwrap();
        for (i, hash_type, byte) in [
            (0, SighashType::SINGLE_ANYONECANPAY, 0x83),
            (1, SighashType::SINGLE_ANYONECANPAY, 0x83),
            (2, SighashType::ALL, 0x01),
        ] {
            let mut c = coins[i].clone();
            c.script_sig = transparent.vin[i].script_sig().0.0.clone();
            verify(
                &c,
                digest(&bundle, &hashes, &coins, i, hash_type).unwrap(),
                byte,
            )
            .unwrap();
        }
        let mut payout = imported.clone();
        payout.payout_zat += 1;
        assert!(buyer_fill(&payout, buyer.clone(), &buyer_key, 1000).is_err());
        let mut token_amount = imported.clone();
        token_amount.sale_record[30] += 1;
        assert!(buyer_fill(&token_amount, buyer.clone(), &buyer_key, 1000).is_err());
        assert!(verify_fill(&token_amount, &buyer, &raw).is_err());
        let mut signed_input = imported.clone();
        signed_input.seller[1].txid[0] ^= 1;
        assert!(buyer_fill(&signed_input, buyer.clone(), &buyer_key, 1000).is_err());
        assert!(verify_fill(&signed_input, &buyer, &raw).is_err());
        let mut unsigned_seller = imported.clone();
        unsigned_seller.seller[0].script_sig.clear();
        assert!(buyer_fill(&unsigned_seller, buyer.clone(), &buyer_key, 1000).is_err());
        assert!(verify_offer(&unsigned_seller).is_err());
        let mut malformed_sale = imported.clone();
        malformed_sale.sale_record[8] = b'!';
        assert!(buyer_fill(&malformed_sale, buyer.clone(), &buyer_key, 1000).is_err());
        let stranger = SecretKey::from_secret_bytes([3; 32]).unwrap();
        assert!(buyer_fill(&imported, buyer, &stranger, 1000).is_err());

        // Check the cryptographic commitments, independent of wallet preflight.
        let changed_payout = unsigned(
            BranchId::Catecash,
            &coins,
            &seller_pub,
            imported.payout_zat + 1,
            &imported.sale_record,
            100,
            Some((&buyer_pub, 7_999)),
        )
        .unwrap();
        assert!(
            verify(
                &imported.seller[0],
                digest(
                    &changed_payout.0,
                    &changed_payout.1,
                    &coins,
                    0,
                    SighashType::SINGLE_ANYONECANPAY
                )
                .unwrap(),
                0x83
            )
            .is_err()
        );
        let changed_record = unsigned(
            BranchId::Catecash,
            &coins,
            &seller_pub,
            imported.payout_zat,
            &token_amount.sale_record,
            100,
            Some((&buyer_pub, 8_000)),
        )
        .unwrap();
        assert!(
            verify(
                &imported.seller[1],
                digest(
                    &changed_record.0,
                    &changed_record.1,
                    &coins,
                    1,
                    SighashType::SINGLE_ANYONECANPAY
                )
                .unwrap(),
                0x83
            )
            .is_err()
        );
        let mut changed_buyer = coins.clone();
        changed_buyer[2].txid[0] ^= 1;
        let altered_input = unsigned(
            BranchId::Catecash,
            &changed_buyer,
            &seller_pub,
            imported.payout_zat,
            &imported.sale_record,
            100,
            Some((&buyer_pub, 8_000)),
        )
        .unwrap();
        let mut signed_buyer = coins[2].clone();
        signed_buyer.script_sig = transparent.vin[2].script_sig().0.0.clone();
        assert!(
            verify(
                &signed_buyer,
                digest(
                    &altered_input.0,
                    &altered_input.1,
                    &changed_buyer,
                    2,
                    SighashType::ALL
                )
                .unwrap(),
                0x01
            )
            .is_err()
        );
        let mut changed_recipient = coins.clone();
        changed_recipient[2].pubkey = PublicKey::from_secret_key(&stranger).serialize().to_vec();
        let altered_recipient = unsigned(
            BranchId::Catecash,
            &changed_recipient,
            &seller_pub,
            imported.payout_zat,
            &imported.sale_record,
            100,
            Some((&buyer_pub, 8_000)),
        )
        .unwrap();
        assert!(
            verify(
                &signed_buyer,
                digest(
                    &altered_recipient.0,
                    &altered_recipient.1,
                    &changed_recipient,
                    2,
                    SighashType::ALL
                )
                .unwrap(),
                0x01
            )
            .is_err()
        );
    }
}
