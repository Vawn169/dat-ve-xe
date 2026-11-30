-- Để riêng một migration: PostgreSQL không cho dùng giá trị enum mới ngay trong giao dịch vừa thêm nó
ALTER TYPE "PaymentStatus" ADD VALUE 'REFUND_DUE';
